#include <esp_now.h>
#include <WiFi.h>
#include <esp_wifi.h>
#include <Preferences.h>

// ==========================================
// 1. CONFIGURACIÓN DE HARDWARE Y RED
// ==========================================
#define PIN_RADAR 26   // HLK-LD2410C (pin OUT) — único sensor en Cochera

// Nombre de tu red Wi-Fi (para detección inicial rápida)
const char* WIFI_SSID = "HUAWEI-2.4G-Jh89";

// REEMPLAZA CON LA DIRECCIÓN MAC DE TU ESP32 CENTRAL
uint8_t macCentral[] = {0xB4, 0xA6, 0x4A, 0x73, 0x50, 0xC4};

// Tiempos de detección y enfriamiento (en milisegundos)
int tiempoPresenciaSeg = 2;                              // Configurable desde app/web vía Central (NVS)
const unsigned long COOLDOWN_RADAR_MS = 5000;            // 5 seg entre detecciones de radar
const unsigned long INTERVALO_LATIDO_MS = 15000;         // 15 seg de reporte "en línea"

Preferences preferences;

// ==========================================
// 2. ESTRUCTURA DE DATOS ESP-NOW
// (Debe ser idéntica a la del ESP32 Central)
// ==========================================
typedef struct struct_mensaje {
  char zona[16];      // "cochera"
  char tipo[16];      // "presencia", "vibracion" o "latido"
  bool alerta;        // true = dispara alarma, false = solo reporte
} struct_mensaje;

typedef struct struct_config_nodo {
  int tiempoPresenciaSeg;
} struct_config_nodo;

struct_mensaje datosEnviar;
esp_now_peer_info_t peerInfo;

volatile bool hayConfigNueva = false;
volatile int nuevoTiempoPresenciaSeg = 2;

uint8_t canalActual = 1;
volatile bool esperandoConfirmacion = false;
volatile bool ultimoEnvioExitoso = false;

unsigned long ultimoRadar = 0;
unsigned long inicioPresenciaMs = 0;
unsigned long ultimoLatido = 0;

// Callback compatible con ESP32 Arduino Core 2.x y 3.x
#if ESP_IDF_VERSION >= ESP_IDF_VERSION_VAL(5, 0, 0)
void onDataSent(const wifi_tx_info_t *info, esp_now_send_status_t status) {
#else
void onDataSent(const uint8_t *mac_addr, esp_now_send_status_t status) {
#endif
  ultimoEnvioExitoso = (status == ESP_NOW_SEND_SUCCESS);
  esperandoConfirmacion = false;
}

#if ESP_IDF_VERSION >= ESP_IDF_VERSION_VAL(5, 0, 0)
void onDataRecv(const esp_now_recv_info_t *info, const uint8_t *incomingData, int len) {
#else
void onDataRecv(const uint8_t *mac, const uint8_t *incomingData, int len) {
#endif
  if (len == sizeof(struct_config_nodo)) {
    struct_config_nodo cfg;
    memcpy(&cfg, incomingData, sizeof(cfg));
    if (cfg.tiempoPresenciaSeg >= 0 && cfg.tiempoPresenciaSeg <= 15) {
      nuevoTiempoPresenciaSeg = cfg.tiempoPresenciaSeg;
      hayConfigNueva = true;
    }
  }
}

// Cambia el canal del radio Wi-Fi y actualiza el peer en ESP-NOW
void cambiarCanal(uint8_t nuevoCanal) {
  canalActual = nuevoCanal;
  esp_wifi_set_promiscuous(true);
  esp_wifi_set_channel(canalActual, WIFI_SECOND_CHAN_NONE);
  esp_wifi_set_promiscuous(false);

  memcpy(peerInfo.peer_addr, macCentral, 6);
  peerInfo.channel = canalActual;
  peerInfo.encrypt = false;

  if (esp_now_is_peer_exist(macCentral)) {
    esp_now_mod_peer(&peerInfo);
  } else {
    esp_now_add_peer(&peerInfo);
  }
}

// Escanea la red para obtener el canal inicial más probable
uint8_t buscarCanalInicial() {
  Serial.println("[WIFI] Escaneando canales de la red...");
  int n = WiFi.scanNetworks();
  for (int i = 0; i < n; i++) {
    if (WiFi.SSID(i) == WIFI_SSID) {
      uint8_t ch = WiFi.channel(i);
      Serial.printf("[WIFI] Red encontrada en canal %d\n", ch);
      WiFi.scanDelete();
      return ch;
    }
  }
  WiFi.scanDelete();
  return 1;
}

// Envía una vez en el canal actual y espera confirmación ACK del Central
bool intentarEnvioEnCanalActual() {
  esperandoConfirmacion = true;
  ultimoEnvioExitoso = false;

  esp_err_t res = esp_now_send(macCentral, (uint8_t *) &datosEnviar, sizeof(datosEnviar));
  if (res != ESP_OK) {
    esperandoConfirmacion = false;
    return false;
  }

  unsigned long inicio = millis();
  while (esperandoConfirmacion && (millis() - inicio < 60)) {
    delay(1);
  }
  return ultimoEnvioExitoso;
}

// Envía el evento; si falla, barre los canales 1..13 hasta hallar el Central
void enviarEventoConAutoCanal(const char* tipoEvento, bool esAlerta) {
  strcpy(datosEnviar.zona, "cochera");
  strcpy(datosEnviar.tipo, tipoEvento);
  datosEnviar.alerta = esAlerta;

  // 1. Intento rápido en el último canal conocido
  if (intentarEnvioEnCanalActual()) {
    Serial.printf("[COCHERA] OK (Canal %d) -> %s | Alerta: %s\n",
                  canalActual, tipoEvento, esAlerta ? "SI" : "NO");
    return;
  }

  // 2. Si falló (el Central cambió de router/canal), buscar en canales 1 al 13
  Serial.println("[ESP-NOW] Sin respuesta en canal actual. Buscando canal del Central...");
  for (uint8_t ch = 1; ch <= 13; ch++) {
    if (ch == canalActual) continue;
    cambiarCanal(ch);
    if (intentarEnvioEnCanalActual()) {
      Serial.printf("[COCHERA] Central localizado en Canal %d -> %s enviado OK\n",
                    canalActual, tipoEvento);
      return;
    }
  }

  Serial.println("[ERROR] Central no responde en ningún canal (1-13). Verifica MAC o alimentación.");
}

void setup() {
  Serial.begin(115200);

  // Reducir frecuencia a 80 MHz para operación 24/7 sin calentamiento
  setCpuFrequencyMhz(80);

  pinMode(PIN_RADAR, INPUT);

  preferences.begin("cochera_cfg", true);
  tiempoPresenciaSeg = preferences.getInt("tp_coch", 2);
  preferences.end();
  Serial.printf("[NVS] Tiempo presencia continua Cochera: %ds\n", tiempoPresenciaSeg);

  WiFi.mode(WIFI_STA);
  WiFi.disconnect();

  Serial.print("MAC de este Nodo Cochera: ");
  Serial.println(WiFi.macAddress());

  uint8_t canalInicial = buscarCanalInicial();

  if (esp_now_init() != ESP_OK) {
    Serial.println("Error inicializando ESP-NOW. Reiniciando...");
    delay(2000);
    ESP.restart();
  }

  esp_now_register_send_cb(onDataSent);
  esp_now_register_recv_cb(onDataRecv);
  cambiarCanal(canalInicial);

  Serial.println("Nodo Cochera iniciado a 80 MHz con auto-detección de canal.");
  enviarEventoConAutoCanal("latido", false);
}

void loop() {
  unsigned long ahora = millis();

  if (hayConfigNueva) {
    hayConfigNueva = false;
    if (nuevoTiempoPresenciaSeg != tiempoPresenciaSeg) {
      tiempoPresenciaSeg = nuevoTiempoPresenciaSeg;
      preferences.begin("cochera_cfg", false);
      preferences.putInt("tp_coch", tiempoPresenciaSeg);
      preferences.end();
      Serial.printf("[ESP-NOW] Nuevo tiempo de presencia continua: %ds (guardado en NVS)\n", tiempoPresenciaSeg);
    }
  }

  // 1. Lectura del Radar de Presencia Humana HLK-LD2410C (GPIO 26)
  // Exige tiempoPresenciaSeg segundos de presencia continua para evitar falsos disparos
  if (digitalRead(PIN_RADAR) == HIGH) {
    if (inicioPresenciaMs == 0) {
      inicioPresenciaMs = ahora;
    }
    unsigned long reqMs = (unsigned long)tiempoPresenciaSeg * 1000UL;
    if ((ahora - inicioPresenciaMs >= reqMs) &&
        (ultimoRadar == 0 || (ahora - ultimoRadar >= COOLDOWN_RADAR_MS))) {
      ultimoRadar = ahora;
      enviarEventoConAutoCanal("presencia", true);
    }
  } else {
    inicioPresenciaMs = 0;
  }

  // 2. Latido periódico cada 15s (mantiene sincronizado el canal aunque no haya intrusión)
  if (ahora - ultimoLatido >= INTERVALO_LATIDO_MS) {
    ultimoLatido = ahora;
    enviarEventoConAutoCanal("latido", false);
  }

  delay(20);
}