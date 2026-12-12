#include <WiFi.h>
#include <esp_now.h>
#include <esp_wifi.h>
#include <HTTPClient.h>
#include <WiFiClientSecure.h>
#include <Preferences.h>
#include <ArduinoJson.h>
#include <time.h>

// ==========================================
// 1. CONFIGURACIÓN DE RED Y SERVIDOR RENDER
// ==========================================
const char* WIFI_SSID     = "HUAWEI-2.4G-Jh89";
const char* WIFI_PASSWORD = "XC3UnnEc";

const char* SERVER_URL    = "https://sistema-seguridad-esp32.onrender.com";
const char* ESP_API_KEY   = "esp32_trujillo_2026";

// ==========================================
// 2. PINES DEL ESP32 CENTRAL (30 PINES)
// ==========================================
const int PIN_SW420      = 26; // Salida DO del sensor de vibración (Puerta Sala)
const int PIN_RADAR_SALA = 27; // Salida OUT del radar HLK-LD2410C (Puerta Sala)
const int PIN_SIRENA     = 25; // Gate del MOSFET para sirena de 12V

// ==========================================
// 3. ESTRUCTURA DEL PAQUETE ESP-NOW
// ==========================================
typedef struct struct_mensaje_nodo {
  char zona[16];      // "cochera" o "patio"
  char tipo[16];      // "presencia", "vibracion" o "latido"
  bool alerta;        // true = disparo de alarma, false = latido de conexión
} struct_mensaje_nodo;

volatile bool hayPaqueteRemoto = false;
struct_mensaje_nodo paqueteRemotoPendiente;

unsigned long ultimoLatidoCocheraMs = 0;
unsigned long ultimoLatidoPatioMs   = 0;

// ==========================================
// 4. ESTADO DEL SISTEMA, HORARIOS Y NVS
// ==========================================
Preferences preferences;

struct HorarioZona {
  bool activo;
  int minEncendido;
  int minApagado;
};

bool zonaSala          = true;
bool zonaCochera       = true;
bool zonaPatio         = true;
bool modoSilencio      = false;
bool sirenaPresenciaSala    = false;
bool sirenaPresenciaCochera = false;
bool sirenaPresenciaPatio   = false;
int  duracionSirenaSeg = 1;
int  duracionSirenaPresenciaSeg = 1;
int  tiempoPresenciaSalaSeg    = 2;
int  tiempoPresenciaCocheraSeg = 2;
int  tiempoPresenciaPatioSeg   = 2;

HorarioZona horSala    = { false, 22 * 60, 6 * 60 + 30 };
HorarioZona horCochera = { true,  22 * 60, 6 * 60 + 30 };
HorarioZona horPatio   = { false, 23 * 60, 6 * 60 + 0  };

bool sirenaActiva          = false;
bool sirenaIntermitente    = false;
bool estadoActualPinSirena = false;
int  duracionSirenaActualSeg = 1;
unsigned long tiempoInicioSirena = 0;

bool primeraSincronizacion = true;
unsigned long ultimoSyncMs = 0;
const unsigned long INTERVALO_SYNC_MS = 4000;

// Cooldowns de sensores
unsigned long ultimaVibracionSalaMs = 0;
const unsigned long COOLDOWN_VIBRACION_MS = 3000;

unsigned long ultimaPresenciaSalaMs    = 0;
unsigned long ultimaPresenciaCocheraMs = 0;
unsigned long ultimaPresenciaPatioMs   = 0;
unsigned long inicioPresenciaSalaMs    = 0;
const unsigned long COOLDOWN_PRESENCIA_MS = 15000; // Lectura / alerta de presencia cada 15s

typedef struct struct_config_nodo {
  int tiempoPresenciaSeg;
} struct_config_nodo;

volatile uint8_t ultimaMacRemota[6] = {0};
uint8_t macCochera[6] = {0};
bool tieneMacCochera = false;

bool enviarAlertHttpPendiente = false;
String httpZona, httpSensor, httpDetalle;
bool httpSirenaDisparada = false;

// ==========================================
// UTILIDADES DE HORA Y HORARIO (UTC-5)
// ==========================================
int parsearHoraAMinutos(const char* hhmm, int valorPorDefecto) {
  if (hhmm == nullptr || strlen(hhmm) < 5) return valorPorDefecto;
  int h = atoi(hhmm);
  int m = atoi(hhmm + 3);
  if (h < 0 || h > 23 || m < 0 || m > 59) return valorPorDefecto;
  return h * 60 + m;
}

String formatearMinutosAHora(int totalMin) {
  int h = (totalMin / 60) % 24;
  int m = totalMin % 60;
  char buf[6];
  snprintf(buf, sizeof(buf), "%02d:%02d", h, m);
  return String(buf);
}

bool evaluarHorario(const HorarioZona& h) {
  if (!h.activo) return true;

  struct tm timeinfo;
  if (!getLocalTime(&timeinfo, 50)) {
    return true;
  }

  int minActual = timeinfo.tm_hour * 60 + timeinfo.tm_min;

  if (h.minEncendido == h.minApagado) {
    return true;
  } else if (h.minEncendido < h.minApagado) {
    return (minActual >= h.minEncendido && minActual < h.minApagado);
  } else {
    return (minActual >= h.minEncendido || minActual < h.minApagado);
  }
}

bool estaZonaEnHorarioActivo(const String& z) {
  if (z == "sala")    return evaluarHorario(horSala);
  if (z == "cochera") return evaluarHorario(horCochera);
  if (z == "patio")   return evaluarHorario(horPatio);
  return true;
}

// ==========================================
// MEMORIA PERMANENTE (NVS)
// ==========================================
void cargarConfiguracionNVS() {
  preferences.begin("alarma_cfg", true);
  zonaSala          = preferences.getBool("z_sala", true);
  zonaCochera       = preferences.getBool("z_cochera", true);
  zonaPatio         = preferences.getBool("z_patio", true);
  modoSilencio      = preferences.getBool("silencio", false);
  bool legacySirPres     = preferences.getBool("sir_pres", false);
  sirenaPresenciaSala    = preferences.getBool("sp_sala", legacySirPres);
  sirenaPresenciaCochera = preferences.getBool("sp_coch", legacySirPres);
  sirenaPresenciaPatio   = preferences.getBool("sp_patio", legacySirPres);
  duracionSirenaSeg = preferences.getInt("duracion", 1);
  duracionSirenaPresenciaSeg = preferences.getInt("dur_pres", duracionSirenaSeg);
  tiempoPresenciaSalaSeg    = preferences.getInt("tp_sala", 2);
  tiempoPresenciaCocheraSeg = preferences.getInt("tp_coch", 2);
  tiempoPresenciaPatioSeg   = preferences.getInt("tp_patio", 2);

  horSala.activo       = preferences.getBool("hs_act", false);
  horSala.minEncendido = preferences.getInt("hs_on", 22 * 60);
  horSala.minApagado   = preferences.getInt("hs_off", 6 * 60 + 30);

  horCochera.activo       = preferences.getBool("hc_act", true);
  horCochera.minEncendido = preferences.getInt("hc_on", 22 * 60);
  horCochera.minApagado   = preferences.getInt("hc_off", 6 * 60 + 30);

  horPatio.activo       = preferences.getBool("hp_act", false);
  horPatio.minEncendido = preferences.getInt("hp_on", 23 * 60);
  horPatio.minApagado   = preferences.getInt("hp_off", 6 * 60);
  preferences.end();

  Serial.printf("[NVS] Cargado -> DurSW:%ds | DurPres:%ds | SirPres(S/C/P):%d/%d/%d | HorCochera:%d\n",
                duracionSirenaSeg, duracionSirenaPresenciaSeg,
                sirenaPresenciaSala, sirenaPresenciaCochera, sirenaPresenciaPatio, horCochera.activo);
}

void guardarConfiguracionNVS() {
  preferences.begin("alarma_cfg", false);
  preferences.putBool("z_sala", zonaSala);
  preferences.putBool("z_cochera", zonaCochera);
  preferences.putBool("z_patio", zonaPatio);
  preferences.putBool("silencio", modoSilencio);
  preferences.putBool("sp_sala", sirenaPresenciaSala);
  preferences.putBool("sp_coch", sirenaPresenciaCochera);
  preferences.putBool("sp_patio", sirenaPresenciaPatio);
  preferences.putInt("duracion", duracionSirenaSeg);
  preferences.putInt("dur_pres", duracionSirenaPresenciaSeg);
  preferences.putInt("tp_sala", tiempoPresenciaSalaSeg);
  preferences.putInt("tp_coch", tiempoPresenciaCocheraSeg);
  preferences.putInt("tp_patio", tiempoPresenciaPatioSeg);

  preferences.putBool("hs_act", horSala.activo);
  preferences.putInt("hs_on", horSala.minEncendido);
  preferences.putInt("hs_off", horSala.minApagado);

  preferences.putBool("hc_act", horCochera.activo);
  preferences.putInt("hc_on", horCochera.minEncendido);
  preferences.putInt("hc_off", horCochera.minApagado);

  preferences.putBool("hp_act", horPatio.activo);
  preferences.putInt("hp_on", horPatio.minEncendido);
  preferences.putInt("hp_off", horPatio.minApagado);
  preferences.end();
}

// ==========================================
// CONTROL DE SIRENA 12V (MOSFET)
// ==========================================
void activarSirena(bool intermitente = false, int duracionSeg = -1) {
  int duracionFinal = (duracionSeg >= 0) ? duracionSeg : duracionSirenaSeg;
  if (duracionFinal <= 0) return;

  sirenaActiva = true;
  sirenaIntermitente = intermitente;
  duracionSirenaActualSeg = duracionFinal;
  tiempoInicioSirena = millis();

  digitalWrite(PIN_SIRENA, HIGH);
  estadoActualPinSirena = true;

  Serial.printf("[SIRENA] >>> ENCENDIDA (%d seg | Modo: %s) <<<\n",
                duracionSirenaActualSeg,
                intermitente ? "INTERMITENTE 1.5s/1s" : "CONTINUO");
}

void apagarSirena() {
  digitalWrite(PIN_SIRENA, LOW);
  estadoActualPinSirena = false;
  sirenaActiva = false;
  sirenaIntermitente = false;
  Serial.println("[SIRENA] Apagada.");
}

void actualizarPatronSirena(unsigned long ahora) {
  if (!sirenaActiva) return;

  unsigned long transcurrido = ahora - tiempoInicioSirena;
  unsigned long duracionTotalMs = (unsigned long)duracionSirenaActualSeg * 1000UL;

  if (transcurrido >= duracionTotalMs) {
    apagarSirena();
    return;
  }

  if (sirenaIntermitente) {
    unsigned long posicionCiclo = transcurrido % 2500UL;
    bool debeSonar = (posicionCiclo < 1500UL);

    if (debeSonar != estadoActualPinSirena) {
      estadoActualPinSirena = debeSonar;
      digitalWrite(PIN_SIRENA, debeSonar ? HIGH : LOW);
    }
  }
}

// ==========================================
// PROCESAMIENTO CENTRAL DE ALERTAS
// ==========================================
void procesarEventoSeguridad(const char* zona, const char* sensor, const char* detalle) {
  String z = String(zona);
  String s = String(sensor);

  if (!estaZonaEnHorarioActivo(z)) {
    Serial.printf("[HORARIO APAGADO] Alerta en '%s' ignorada fuera de su horario.\n", zona);
    return;
  }

  bool zonaHabilitada = false;
  if (z == "sala")         zonaHabilitada = zonaSala;
  else if (z == "cochera") zonaHabilitada = zonaCochera;
  else if (z == "patio")   zonaHabilitada = zonaPatio;

  if (!zonaHabilitada) {
    Serial.printf("[ALERTA IGNORADA] Zona '%s' está desarmada.\n", zona);
    return;
  }

  // Enfriamiento de 15 segundos para sensores de presencia en cualquier zona
  unsigned long ahora = millis();
  bool esPresencia = (s == "presencia" || s == "radar");
  if (esPresencia) {
    unsigned long* ultimoMsPtr = nullptr;
    if (z == "sala")         ultimoMsPtr = &ultimaPresenciaSalaMs;
    else if (z == "cochera") ultimoMsPtr = &ultimaPresenciaCocheraMs;
    else if (z == "patio")   ultimoMsPtr = &ultimaPresenciaPatioMs;

    if (ultimoMsPtr != nullptr) {
      if (*ultimoMsPtr != 0 && (ahora - *ultimoMsPtr < COOLDOWN_PRESENCIA_MS)) {
        return; // Aún dentro de los 15 segundos de espera para esta zona
      }
      *ultimoMsPtr = ahora;
    }
  }

  // Decidir si dispara sirena física o solo envía notificación
  bool disparoFisico = false;
  bool sirenaPresenciaZona = false;
  if (z == "sala")         sirenaPresenciaZona = sirenaPresenciaSala;
  else if (z == "cochera") sirenaPresenciaZona = sirenaPresenciaCochera;
  else if (z == "patio")   sirenaPresenciaZona = sirenaPresenciaPatio;

  int duracionAUsar = esPresencia ? duracionSirenaPresenciaSeg : duracionSirenaSeg;
  bool permitirSirena = !modoSilencio && (!esPresencia || sirenaPresenciaZona) && (duracionAUsar > 0);

  if (permitirSirena) {
    bool usarIntermitencia = (z == "cochera");
    activarSirena(usarIntermitencia, duracionAUsar);
    disparoFisico = true;
  } else {
    Serial.printf("[SOLO NOTIFICACION] Alerta (%s) en %s sin sonar sirena.\n", sensor, zona);
  }

  httpZona = z;
  httpSensor = s;
  httpDetalle = String(detalle);
  httpSirenaDisparada = disparoFisico;
  enviarAlertHttpPendiente = true;
}

void enviarConfigANodoCochera() {
  if (!tieneMacCochera) return;
  esp_now_peer_info_t peerInfo = {};
  memcpy(peerInfo.peer_addr, macCochera, 6);
  peerInfo.channel = WiFi.channel();
  peerInfo.encrypt = false;
  if (esp_now_is_peer_exist(macCochera)) {
    esp_now_mod_peer(&peerInfo);
  } else {
    esp_now_add_peer(&peerInfo);
  }
  struct_config_nodo cfg;
  cfg.tiempoPresenciaSeg = tiempoPresenciaCocheraSeg;
  esp_now_send(macCochera, (uint8_t *)&cfg, sizeof(cfg));
}

// ==========================================
// CALLBACK DE RECEPCIÓN ESP-NOW
// ==========================================
#if ESP_ARDUINO_VERSION_MAJOR >= 3
void onDataRecv(const esp_now_recv_info_t *info, const uint8_t *incomingData, int len) {
  if (len == sizeof(struct_mensaje_nodo)) {
    memcpy((void*)ultimaMacRemota, info->src_addr, 6);
    memcpy((void*)&paqueteRemotoPendiente, incomingData, sizeof(struct_mensaje_nodo));
    hayPaqueteRemoto = true;
  }
}
#else
void onDataRecv(const uint8_t *mac, const uint8_t *incomingData, int len) {
  if (len == sizeof(struct_mensaje_nodo)) {
    memcpy((void*)ultimaMacRemota, mac, 6);
    memcpy((void*)&paqueteRemotoPendiente, incomingData, sizeof(struct_mensaje_nodo));
    hayPaqueteRemoto = true;
  }
}
#endif

// ==========================================
// COMUNICACIÓN HTTP CON RENDER
// ==========================================
void enviarAlertaARender() {
  if (WiFi.status() != WL_CONNECTED) return;

  WiFiClientSecure client;
  client.setInsecure();
  HTTPClient http;

  String url = String(SERVER_URL) + "/api/esp32/alert";
  if (http.begin(client, url)) {
    http.addHeader("Content-Type", "application/json");
    http.addHeader("x-esp-key", ESP_API_KEY);
    http.setTimeout(5000);

    StaticJsonDocument<256> doc;
    doc["zona"] = httpZona;
    doc["sensor"] = httpSensor;
    doc["detalle"] = httpDetalle;
    doc["sirenaDisparada"] = httpSirenaDisparada;

    String payload;
    serializeJson(doc, payload);

    http.POST(payload);
    http.end();
  }
}

void sincronizarConRender() {
  if (WiFi.status() != WL_CONNECTED) return;

  WiFiClientSecure client;
  client.setInsecure();
  HTTPClient http;

  String url = String(SERVER_URL) + "/api/esp32/sync";
  if (http.begin(client, url)) {
    http.addHeader("Content-Type", "application/json");
    http.addHeader("x-esp-key", ESP_API_KEY);
    http.setTimeout(5000);

    StaticJsonDocument<768> docOut;
    docOut["sirenaActiva"] = sirenaActiva;
    docOut["inicializando"] = primeraSincronizacion;

    JsonObject actObj = docOut.createNestedObject("horariosActivosAhora");
    actObj["sala"] = evaluarHorario(horSala);
    actObj["cochera"] = evaluarHorario(horCochera);
    actObj["patio"] = evaluarHorario(horPatio);

    JsonObject zonasObj = docOut.createNestedObject("zonasNvs");
    zonasObj["sala"] = zonaSala;
    zonasObj["cochera"] = zonaCochera;
    zonasObj["patio"] = zonaPatio;
    docOut["modoSilencioNvs"] = modoSilencio;
    JsonObject sirPresObj = docOut.createNestedObject("sirenaEnPresenciaZonasNvs");
    sirPresObj["sala"] = sirenaPresenciaSala;
    sirPresObj["cochera"] = sirenaPresenciaCochera;
    sirPresObj["patio"] = sirenaPresenciaPatio;
    docOut["sirenaEnPresenciaNvs"] = (sirenaPresenciaSala || sirenaPresenciaCochera || sirenaPresenciaPatio);
    docOut["duracionSirenaNvs"] = duracionSirenaSeg;
    docOut["duracionSirenaPresenciaNvs"] = duracionSirenaPresenciaSeg;

    JsonObject tpObj = docOut.createNestedObject("tiempoPresenciaContinuaNvs");
    tpObj["sala"] = tiempoPresenciaSalaSeg;
    tpObj["cochera"] = tiempoPresenciaCocheraSeg;
    tpObj["patio"] = tiempoPresenciaPatioSeg;

    JsonObject horObj = docOut.createNestedObject("horariosNvs");
    JsonObject hs = horObj.createNestedObject("sala");
    hs["activo"] = horSala.activo;
    hs["horaEncendido"] = formatearMinutosAHora(horSala.minEncendido);
    hs["horaApagado"] = formatearMinutosAHora(horSala.minApagado);

    JsonObject hc = horObj.createNestedObject("cochera");
    hc["activo"] = horCochera.activo;
    hc["horaEncendido"] = formatearMinutosAHora(horCochera.minEncendido);
    hc["horaApagado"] = formatearMinutosAHora(horCochera.minApagado);

    JsonObject hp = horObj.createNestedObject("patio");
    hp["activo"] = horPatio.activo;
    hp["horaEncendido"] = formatearMinutosAHora(horPatio.minEncendido);
    hp["horaApagado"] = formatearMinutosAHora(horPatio.minApagado);

    String payload;
    serializeJson(docOut, payload);

    int httpCode = http.POST(payload);
    if (httpCode == 200) {
      String respuesta = http.getString();
      StaticJsonDocument<1536> docIn;
      DeserializationError err = deserializeJson(docIn, respuesta);

      if (!err && docIn["ok"]) {
        primeraSincronizacion = false;

        bool nSala       = docIn["zonas"]["sala"] | zonaSala;
        bool nCochera    = docIn["zonas"]["cochera"] | zonaCochera;
        bool nPatio      = docIn["zonas"]["patio"] | zonaPatio;
        bool nSilencio   = docIn["modoSilencio"] | modoSilencio;
        bool nSpSala    = docIn["sirenaEnPresenciaZonas"]["sala"].is<bool>()
                            ? docIn["sirenaEnPresenciaZonas"]["sala"].as<bool>()
                            : (docIn["sirenaEnPresencia"].is<bool>() ? docIn["sirenaEnPresencia"].as<bool>() : sirenaPresenciaSala);
        bool nSpCochera = docIn["sirenaEnPresenciaZonas"]["cochera"].is<bool>()
                            ? docIn["sirenaEnPresenciaZonas"]["cochera"].as<bool>()
                            : (docIn["sirenaEnPresencia"].is<bool>() ? docIn["sirenaEnPresencia"].as<bool>() : sirenaPresenciaCochera);
        bool nSpPatio   = docIn["sirenaEnPresenciaZonas"]["patio"].is<bool>()
                            ? docIn["sirenaEnPresenciaZonas"]["patio"].as<bool>()
                            : (docIn["sirenaEnPresencia"].is<bool>() ? docIn["sirenaEnPresencia"].as<bool>() : sirenaPresenciaPatio);
        int  nDuracion   = docIn["duracionSirenaSeg"] | duracionSirenaSeg;
        int  nDurPres    = docIn["duracionSirenaPresenciaSeg"] | duracionSirenaPresenciaSeg;
        int  nTpSala     = docIn["tiempoPresenciaContinuaSeg"]["sala"] | tiempoPresenciaSalaSeg;
        int  nTpCochera  = docIn["tiempoPresenciaContinuaSeg"]["cochera"] | tiempoPresenciaCocheraSeg;
        int  nTpPatio    = docIn["tiempoPresenciaContinuaSeg"]["patio"] | tiempoPresenciaPatioSeg;

        bool nHsAct = docIn["horarios"]["sala"]["activo"] | horSala.activo;
        int  nHsOn  = parsearHoraAMinutos(docIn["horarios"]["sala"]["horaEncendido"], horSala.minEncendido);
        int  nHsOff = parsearHoraAMinutos(docIn["horarios"]["sala"]["horaApagado"], horSala.minApagado);

        bool nHcAct = docIn["horarios"]["cochera"]["activo"] | horCochera.activo;
        int  nHcOn  = parsearHoraAMinutos(docIn["horarios"]["cochera"]["horaEncendido"], horCochera.minEncendido);
        int  nHcOff = parsearHoraAMinutos(docIn["horarios"]["cochera"]["horaApagado"], horCochera.minApagado);

        bool nHpAct = docIn["horarios"]["patio"]["activo"] | horPatio.activo;
        int  nHpOn  = parsearHoraAMinutos(docIn["horarios"]["patio"]["horaEncendido"], horPatio.minEncendido);
        int  nHpOff = parsearHoraAMinutos(docIn["horarios"]["patio"]["horaApagado"], horPatio.minApagado);

        bool cambio = (nSala != zonaSala || nCochera != zonaCochera || nPatio != zonaPatio ||
                       nSilencio != modoSilencio ||
                       nSpSala != sirenaPresenciaSala || nSpCochera != sirenaPresenciaCochera || nSpPatio != sirenaPresenciaPatio ||
                       nDuracion != duracionSirenaSeg || nDurPres != duracionSirenaPresenciaSeg ||
                       nTpSala != tiempoPresenciaSalaSeg || nTpCochera != tiempoPresenciaCocheraSeg || nTpPatio != tiempoPresenciaPatioSeg ||
                       nHsAct != horSala.activo || nHsOn != horSala.minEncendido || nHsOff != horSala.minApagado ||
                       nHcAct != horCochera.activo || nHcOn != horCochera.minEncendido || nHcOff != horCochera.minApagado ||
                       nHpAct != horPatio.activo || nHpOn != horPatio.minEncendido || nHpOff != horPatio.minApagado);

        if (cambio) {
          bool cambioTpCochera = (nTpCochera != tiempoPresenciaCocheraSeg);
          zonaSala = nSala;
          zonaCochera = nCochera;
          zonaPatio = nPatio;
          modoSilencio = nSilencio;
          sirenaPresenciaSala = nSpSala;
          sirenaPresenciaCochera = nSpCochera;
          sirenaPresenciaPatio = nSpPatio;
          duracionSirenaSeg = nDuracion;
          duracionSirenaPresenciaSeg = nDurPres;
          tiempoPresenciaSalaSeg = nTpSala;
          tiempoPresenciaCocheraSeg = nTpCochera;
          tiempoPresenciaPatioSeg = nTpPatio;

          horSala    = { nHsAct, nHsOn, nHsOff };
          horCochera = { nHcAct, nHcOn, nHcOff };
          horPatio   = { nHpAct, nHpOn, nHpOff };

          guardarConfiguracionNVS();
          Serial.println("[SYNC] Configuración guardada en NVS.");
          if (cambioTpCochera) {
            enviarConfigANodoCochera();
          }
        }

        const char* comando = docIn["comando"];
        if (comando != nullptr) {
          String cmd = String(comando);
          if (cmd == "APAGAR_SIRENA") {
            apagarSirena();
          } else if (cmd == "TEST_SIRENA") {
            activarSirena(false);
          }
        }
      }
    }
    http.end();
  }
}

void setup() {
  setCpuFrequencyMhz(80);
  Serial.begin(115200);
  delay(500);

  pinMode(PIN_SIRENA, OUTPUT);
  digitalWrite(PIN_SIRENA, LOW);
  pinMode(PIN_SW420, INPUT);
  pinMode(PIN_RADAR_SALA, INPUT);

  cargarConfiguracionNVS();

  WiFi.mode(WIFI_STA);
  WiFi.begin(WIFI_SSID, WIFI_PASSWORD);

  Serial.print("Conectando a Wi-Fi");
  int intentos = 0;
  while (WiFi.status() != WL_CONNECTED && intentos < 30) {
    delay(500);
    Serial.print(".");
    intentos++;
  }
  Serial.println();

  if (WiFi.status() == WL_CONNECTED) {
    Serial.print("Wi-Fi conectado. IP: ");
    Serial.println(WiFi.localIP());
    configTime(-5 * 3600, 0, "pool.ntp.org", "time.nist.gov");
  }

  Serial.print("DIRECCIÓN MAC ESP32 CENTRAL: ");
  Serial.println(WiFi.macAddress());

  if (esp_now_init() == ESP_OK) {
    esp_now_register_recv_cb(onDataRecv);
    Serial.printf("Receptor ESP-NOW listo en canal %d.\n", WiFi.channel());
  }
}

void loop() {
  unsigned long ahora = millis();

  // 1. Procesar paquetes ESP-NOW recibidos de Cochera o Patio
  if (hayPaqueteRemoto) {
    struct_mensaje_nodo msg;
    noInterrupts();
    memcpy(&msg, (const void*)&paqueteRemotoPendiente, sizeof(struct_mensaje_nodo));
    hayPaqueteRemoto = false;
    interrupts();

    String z = String(msg.zona);
    String t = String(msg.tipo);

    if (z == "cochera") {
      ultimoLatidoCocheraMs = ahora;
      memcpy(macCochera, (const void*)ultimaMacRemota, 6);
      tieneMacCochera = true;
      if (!msg.alerta) {
        enviarConfigANodoCochera();
      }
    }
    if (z == "patio")   ultimoLatidoPatioMs   = ahora;

    if (!msg.alerta) {
      Serial.printf("[ESP-NOW] Latido recibido de: %s\n", msg.zona);
    } else {
      String detalleLegible = (t == "presencia")
        ? "Presencia humana detectada por radar"
        : "Vibración / golpe detectado en portón";

      procesarEventoSeguridad(msg.zona, msg.tipo, detalleLegible.c_str());
    }
  }

  // 2. Lectura local del sensor SW-420 en Puerta Principal (Sala)
  if (digitalRead(PIN_SW420) == HIGH) {
    if (ahora - ultimaVibracionSalaMs > COOLDOWN_VIBRACION_MS) {
      ultimaVibracionSalaMs = ahora;
      Serial.println("[LOCAL] Vibración detectada en Puerta Principal (Sala)");
      procesarEventoSeguridad("sala", "vibracion", "Vibración / golpe en puerta principal");
    }
  }

  // 3. Lectura local del radar HLK-LD2410C en Puerta Principal (Sala)
  // Exige tiempoPresenciaSalaSeg segundos de presencia continua (cooldown 15s)
  if (digitalRead(PIN_RADAR_SALA) == HIGH) {
    if (inicioPresenciaSalaMs == 0) {
      inicioPresenciaSalaMs = ahora;
    }
    unsigned long reqSalaMs = (unsigned long)tiempoPresenciaSalaSeg * 1000UL;
    if ((ahora - inicioPresenciaSalaMs >= reqSalaMs) &&
        (ultimaPresenciaSalaMs == 0 || (ahora - ultimaPresenciaSalaMs >= COOLDOWN_PRESENCIA_MS))) {
      Serial.printf("[LOCAL] Presencia continua (>=%ds) detectada por radar en Puerta Principal (Sala)\n", tiempoPresenciaSalaSeg);
      procesarEventoSeguridad("sala", "presencia", "Presencia humana detectada en puerta principal");
    }
  } else {
    inicioPresenciaSalaMs = 0;
  }

  // 4. Control de tiempo y patrón (continuo o intermitente) de la sirena
  actualizarPatronSirena(ahora);

  // 5. Envío de alerta HTTP pendiente al servidor Render
  if (enviarAlertHttpPendiente) {
    enviarAlertHttpPendiente = false;
    enviarAlertaARender();
  }

  // 6. Sincronización periódica cada 4 segundos con Render
  if (ahora - ultimoSyncMs >= INTERVALO_SYNC_MS) {
    ultimoSyncMs = ahora;
    if (WiFi.status() != WL_CONNECTED) {
      WiFi.reconnect();
    } else {
      sincronizarConRender();
    }
  }
}