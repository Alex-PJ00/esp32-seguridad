#include <WiFi.h>
#include <esp_now.h>
#include <esp_wifi.h>
#include <HTTPClient.h>
#include <WiFiClientSecure.h>
#include <Preferences.h>
#include <ArduinoJson.h>
#include <time.h>
#include <mbedtls/md.h>
#include <mbedtls/base64.h>

// ==========================================
// 1. CONFIGURACIÓN DE RED, DVR Y SERVIDOR RENDER
// ==========================================
const char* WIFI_SSID     = "HUAWEI-2.4G-Jh89";
const char* WIFI_PASSWORD = "XC3UnnEc";

const char* SERVER_URL    = "https://sistema-seguridad-esp32.onrender.com";
const char* ESP_API_KEY   = "esp32_trujillo_2026";

const char* DVR_IP        = "192.168.18.38";
const char* DVR_USER      = "admin";
const char* DVR_PASS      = "Hik12345";
const size_t MAX_CAPTURE_BYTES = 130 * 1024; // Límite de 130 KB para proteger RAM del ESP32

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

volatile bool sirenaActiva          = false;
volatile bool sirenaIntermitente    = false;
volatile bool estadoActualPinSirena = false;
volatile int  duracionSirenaActualSeg = 1;
volatile unsigned long tiempoInicioSirena = 0;

bool primeraSincronizacion = true;
unsigned long ultimoSyncMs = 0;
const unsigned long INTERVALO_SYNC_MS = 4000;

// Cooldowns de sensores
volatile bool vibracionSalaPendiente = false;
unsigned long ultimaVibracionSalaMs = 0;
const unsigned long COOLDOWN_VIBRACION_MS = 3000;

unsigned long ultimaPresenciaSalaMs    = 0;
unsigned long ultimaPresenciaCocheraMs = 0;
unsigned long ultimaPresenciaPatioMs   = 0;
unsigned long inicioPresenciaSalaMs    = 0;
unsigned long ultimoHighRadarSalaMs    = 0;
const unsigned long COOLDOWN_PRESENCIA_MS = 15000; // Lectura / alerta de presencia cada 15s

portMUX_TYPE sirenMux = portMUX_INITIALIZER_UNLOCKED;
portMUX_TYPE cfgMux   = portMUX_INITIALIZER_UNLOCKED;

typedef struct struct_config_nodo {
  int tiempoPresenciaSeg;
} struct_config_nodo;

volatile uint8_t ultimaMacRemota[6] = {0};
uint8_t macCochera[6] = {0};
bool tieneMacCochera = false;

volatile bool enviarAlertHttpPendiente = false;
String httpZona, httpSensor, httpDetalle, httpAlertaId;
volatile bool httpSirenaDisparada = false;
volatile bool capturarDvrPendiente = false;
String capturaAlertaId = "";

portMUX_TYPE redMux = portMUX_INITIALIZER_UNLOCKED;
bool ntpSincronizado = false;
unsigned long ultimoIntentoNtpMs = 0;
unsigned long ultimoReintentoWifiMs = 0;
volatile bool reinicioPendiente = false;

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

String obtenerHoraActualStr() {
  struct tm timeinfo;
  if (!getLocalTime(&timeinfo, 10) || timeinfo.tm_year <= 120) {
    return "--:--";
  }
  char buf[6];
  snprintf(buf, sizeof(buf), "%02d:%02d", timeinfo.tm_hour, timeinfo.tm_min);
  return String(buf);
}

void verificarYSincronizarNtp(unsigned long ahora) {
  if (WiFi.status() != WL_CONNECTED) return;

  struct tm timeinfo;
  if (getLocalTime(&timeinfo, 10) && timeinfo.tm_year > 120) {
    if (!ntpSincronizado) {
      ntpSincronizado = true;
      Serial.printf("[NTP] Hora sincronizada: %02d:%02d:%02d\n",
                    timeinfo.tm_hour, timeinfo.tm_min, timeinfo.tm_sec);
    }
    return;
  }

  ntpSincronizado = false;
  if (ultimoIntentoNtpMs == 0 || (ahora - ultimoIntentoNtpMs >= 30000UL)) {
    ultimoIntentoNtpMs = ahora;
    Serial.println("[NTP] Solicitando hora a servidores NTP...");
    configTime(-5 * 3600, 0, "pool.ntp.org", "time.nist.gov");
  }
}

bool evaluarHorario(const HorarioZona& h) {
  if (!h.activo) return true;

  struct tm timeinfo;
  if (!getLocalTime(&timeinfo, 10) || timeinfo.tm_year <= 120) {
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
  HorarioZona h;
  portENTER_CRITICAL(&cfgMux);
  if (z == "sala")         h = horSala;
  else if (z == "cochera") h = horCochera;
  else if (z == "patio")   h = horPatio;
  else {
    portEXIT_CRITICAL(&cfgMux);
    return true;
  }
  portEXIT_CRITICAL(&cfgMux);
  return evaluarHorario(h);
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

void IRAM_ATTR isrVibracionSala() {
  vibracionSalaPendiente = true;
}

// ==========================================
// CONTROL DE SIRENA 12V (MOSFET)
// ==========================================
void activarSirena(bool intermitente = false, int duracionSeg = -1) {
  int duracionFinal = (duracionSeg >= 0) ? duracionSeg : duracionSirenaSeg;
  if (duracionFinal <= 0) return;

  portENTER_CRITICAL(&sirenMux);
  sirenaActiva = true;
  sirenaIntermitente = intermitente;
  duracionSirenaActualSeg = duracionFinal;
  tiempoInicioSirena = millis();

  digitalWrite(PIN_SIRENA, HIGH);
  estadoActualPinSirena = true;
  portEXIT_CRITICAL(&sirenMux);

  Serial.printf("[SIRENA] >>> ENCENDIDA (%d seg | Modo: %s) <<<\n",
                duracionFinal,
                intermitente ? "INTERMITENTE 1.5s/1s" : "CONTINUO");
}

void apagarSirena() {
  portENTER_CRITICAL(&sirenMux);
  digitalWrite(PIN_SIRENA, LOW);
  estadoActualPinSirena = false;
  sirenaActiva = false;
  sirenaIntermitente = false;
  portEXIT_CRITICAL(&sirenMux);
  Serial.println("[SIRENA] Apagada.");
}

void actualizarPatronSirena(unsigned long ahora) {
  portENTER_CRITICAL(&sirenMux);
  if (!sirenaActiva) {
    portEXIT_CRITICAL(&sirenMux);
    return;
  }

  unsigned long transcurrido = ahora - tiempoInicioSirena;
  unsigned long duracionTotalMs = (unsigned long)duracionSirenaActualSeg * 1000UL;

  if (transcurrido >= duracionTotalMs) {
    digitalWrite(PIN_SIRENA, LOW);
    estadoActualPinSirena = false;
    sirenaActiva = false;
    sirenaIntermitente = false;
    portEXIT_CRITICAL(&sirenMux);
    Serial.println("[SIRENA] Apagada.");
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
  portEXIT_CRITICAL(&sirenMux);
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
  bool silencioLocal = false;
  bool sirenaPresenciaZona = false;
  int durSW = 1;
  int durPres = 1;

  portENTER_CRITICAL(&cfgMux);
  if (z == "sala") {
    zonaHabilitada = zonaSala;
    sirenaPresenciaZona = sirenaPresenciaSala;
  } else if (z == "cochera") {
    zonaHabilitada = zonaCochera;
    sirenaPresenciaZona = sirenaPresenciaCochera;
  } else if (z == "patio") {
    zonaHabilitada = zonaPatio;
    sirenaPresenciaZona = sirenaPresenciaPatio;
  }
  silencioLocal = modoSilencio;
  durSW = duracionSirenaSeg;
  durPres = duracionSirenaPresenciaSeg;
  portEXIT_CRITICAL(&cfgMux);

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
  int duracionAUsar = esPresencia ? durPres : durSW;
  bool permitirSirena = !silencioLocal && (!esPresencia || sirenaPresenciaZona) && (duracionAUsar > 0);

  if (permitirSirena) {
    bool usarIntermitencia = (z == "cochera");
    activarSirena(usarIntermitencia, duracionAUsar);
    disparoFisico = true;
  } else {
    Serial.printf("[SOLO NOTIFICACION] Alerta (%s) en %s sin sonar sirena (silencio=%d, sirPresZona=%d, dur=%d).\n",
                  sensor, zona, silencioLocal, sirenaPresenciaZona, duracionAUsar);
  }

  portENTER_CRITICAL(&redMux);
  httpZona = z;
  httpSensor = s;
  httpDetalle = String(detalle);
  httpSirenaDisparada = disparoFisico;
  if (z == "sala" && s == "vibracion") {
    httpAlertaId = "sala-vib-" + String(millis());
  } else {
    httpAlertaId = String(millis()) + "-" + String(random(1000, 9999));
  }
  enviarAlertHttpPendiente = true;

  if (z == "sala" && (esPresencia || s == "vibracion")) {
    capturaAlertaId = httpAlertaId;
    capturarDvrPendiente = true;
  }
  portEXIT_CRITICAL(&redMux);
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

    StaticJsonDocument<384> doc;
    doc["zona"] = httpZona;
    doc["sensor"] = httpSensor;
    doc["detalle"] = httpDetalle;
    doc["sirenaDisparada"] = httpSirenaDisparada;
    doc["alertaId"] = httpAlertaId;

    String payload;
    serializeJson(doc, payload);

    http.POST(payload);
    http.end();
  }
}

// ==========================================
// CAPTURA JPEG DESDE DVR HIKVISION (ISAPI)
// ==========================================
String calcularMd5Hex(const String& texto) {
  unsigned char hash[16];
  mbedtls_md_context_t ctx;
  mbedtls_md_init(&ctx);
  mbedtls_md_setup(&ctx, mbedtls_md_info_from_type(MBEDTLS_MD_MD5), 0);
  mbedtls_md_starts(&ctx);
  mbedtls_md_update(&ctx, (const unsigned char*)texto.c_str(), texto.length());
  mbedtls_md_finish(&ctx, hash);
  mbedtls_md_free(&ctx);

  char hexOut[33];
  for (int i = 0; i < 16; i++) {
    sprintf(hexOut + (i * 2), "%02x", hash[i]);
  }
  hexOut[32] = '\0';
  return String(hexOut);
}

String extraerParametroDigest(const String& header, const char* clave) {
  String patron = String(clave) + "=";
  int idx = header.indexOf(patron);
  if (idx < 0) return "";
  int start = idx + patron.length();
  if (start < (int)header.length() && header[start] == '"') {
    start++;
    int end = header.indexOf('"', start);
    return end > start ? header.substring(start, end) : "";
  }
  int end = header.indexOf(',', start);
  if (end < 0) end = header.length();
  String val = header.substring(start, end);
  val.trim();
  return val;
}

String construirBasicAuth(const char* user, const char* pass) {
  String creds = String(user) + ":" + String(pass);
  size_t outLen = 0;
  unsigned char encoded[128];
  if (mbedtls_base64_encode(encoded, sizeof(encoded) - 1, &outLen,
                            (const unsigned char*)creds.c_str(), creds.length()) == 0) {
    encoded[outLen] = '\0';
    return "Basic " + String((char*)encoded);
  }
  return "";
}

String construirDigestAuth(const String& wwwAuth, const char* metodo, const char* uri) {
  String realm  = extraerParametroDigest(wwwAuth, "realm");
  String nonce  = extraerParametroDigest(wwwAuth, "nonce");
  String qop    = extraerParametroDigest(wwwAuth, "qop");
  String opaque = extraerParametroDigest(wwwAuth, "opaque");

  String ha1 = calcularMd5Hex(String(DVR_USER) + ":" + realm + ":" + String(DVR_PASS));
  String ha2 = calcularMd5Hex(String(metodo) + ":" + String(uri));
  String nc = "00000001";
  String cnonce = String(random(100000, 999999));

  String response;
  String qopUsado = "";
  if (qop.indexOf("auth") >= 0) {
    qopUsado = "auth";
    response = calcularMd5Hex(ha1 + ":" + nonce + ":" + nc + ":" + cnonce + ":" + qopUsado + ":" + ha2);
  } else {
    response = calcularMd5Hex(ha1 + ":" + nonce + ":" + ha2);
  }

  String auth = "Digest username=\"" + String(DVR_USER) +
                "\", realm=\"" + realm +
                "\", nonce=\"" + nonce +
                "\", uri=\"" + String(uri) +
                "\", response=\"" + response + "\"";
  if (qopUsado.length() > 0) {
    auth += ", qop=" + qopUsado + ", nc=" + nc + ", cnonce=\"" + cnonce + "\"";
  }
  if (opaque.length() > 0) {
    auth += ", opaque=\"" + opaque + "\"";
  }
  return auth;
}

void capturarYSubirCanalDVR(const char* rutaIsapi, const char* canalEtiqueta, const String& alertaId) {
  if (WiFi.status() != WL_CONNECTED) return;

  String urlDvr = String("http://") + DVR_IP + String(rutaIsapi);
  HTTPClient httpDvr;
  const char* headerKeys[] = { "WWW-Authenticate" };
  httpDvr.collectHeaders(headerKeys, 1);
  httpDvr.setTimeout(3500);

  if (!httpDvr.begin(urlDvr)) {
    Serial.printf("[DVR] Error iniciando conexión para canal %s\n", canalEtiqueta);
    return;
  }

  int code = httpDvr.GET();
  String authHeader = "";

  if (code == 401) {
    String wwwAuth = httpDvr.header("WWW-Authenticate");
    httpDvr.end();

    if (wwwAuth.indexOf("Digest") >= 0 || wwwAuth.indexOf("digest") >= 0) {
      authHeader = construirDigestAuth(wwwAuth, "GET", rutaIsapi);
    } else {
      authHeader = construirBasicAuth(DVR_USER, DVR_PASS);
    }

    if (!httpDvr.begin(urlDvr)) return;
    httpDvr.setTimeout(6000);
    if (authHeader.length() > 0) {
      httpDvr.addHeader("Authorization", authHeader);
    }
    code = httpDvr.GET();
  }

  if (code != 200) {
    Serial.printf("[DVR] Canal %s respondió HTTP %d\n", canalEtiqueta, code);
    httpDvr.end();
    return;
  }

  int contentLen = httpDvr.getSize();
  if (contentLen > (int)MAX_CAPTURE_BYTES) {
    Serial.printf("[DVR] Canal %s excede límite de 130 KB (%d bytes)\n", canalEtiqueta, contentLen);
    httpDvr.end();
    return;
  }

  size_t allocSize = (contentLen > 0) ? (size_t)contentLen : MAX_CAPTURE_BYTES;
  uint8_t* buffer = (uint8_t*)malloc(allocSize);
  if (!buffer) {
    Serial.printf("[DVR] Sin memoria RAM para capturar canal %s\n", canalEtiqueta);
    httpDvr.end();
    return;
  }

  WiFiClient* stream = httpDvr.getStreamPtr();
  size_t bytesRead = 0;
  unsigned long inicioLectura = millis();

  while (httpDvr.connected() && (contentLen < 0 || bytesRead < (size_t)contentLen)) {
    size_t avail = stream->available();
    if (avail > 0) {
      size_t espacio = allocSize - bytesRead;
      if (espacio == 0) break;
      size_t porLeer = avail < espacio ? avail : espacio;
      int leidos = stream->readBytes(buffer + bytesRead, porLeer);
      if (leidos > 0) {
        bytesRead += (size_t)leidos;
        inicioLectura = millis();
      }
    } else if (millis() - inicioLectura > 3000) {
      break;
    } else {
      delay(2);
    }
    actualizarPatronSirena(millis());
  }
  httpDvr.end();

  if (bytesRead == 0) {
    Serial.printf("[DVR] Canal %s devolvió 0 bytes\n", canalEtiqueta);
    free(buffer);
    return;
  }

  Serial.printf("[DVR] Canal %s capturado (%u bytes). Subiendo a Render...\n",
                canalEtiqueta, (unsigned int)bytesRead);

  WiFiClientSecure clientRender;
  clientRender.setInsecure();
  HTTPClient httpUpload;
  String uploadUrl = String(SERVER_URL) + "/api/capturas";

  if (httpUpload.begin(clientRender, uploadUrl)) {
    httpUpload.setTimeout(8000);
    httpUpload.addHeader("Content-Type", "image/jpeg");
    httpUpload.addHeader("x-esp-key", ESP_API_KEY);
    httpUpload.addHeader("x-alerta-id", alertaId);
    httpUpload.addHeader("x-zona", "sala");
    httpUpload.addHeader("x-canal", canalEtiqueta);

    int uploadCode = httpUpload.POST(buffer, bytesRead);
    Serial.printf("[DVR] Subida canal %s -> HTTP %d\n", canalEtiqueta, uploadCode);
    httpUpload.end();
  }

  free(buffer);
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

    DynamicJsonDocument docOut(1536);
    docOut["sirenaActiva"] = sirenaActiva;
    docOut["inicializando"] = primeraSincronizacion;
    docOut["ntpOk"] = ntpSincronizado;
    docOut["horaEsp32"] = obtenerHoraActualStr();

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
      DynamicJsonDocument docIn(2048);
      DeserializationError err = deserializeJson(docIn, respuesta);
      if (err) {
        Serial.printf("[SYNC] Error parseando JSON (%s)\n", err.c_str());
      }

      if (!err && docIn["ok"]) {
        primeraSincronizacion = false;

        bool nSala       = docIn["zonas"]["sala"].is<bool>() ? docIn["zonas"]["sala"].as<bool>() : zonaSala;
        bool nCochera    = docIn["zonas"]["cochera"].is<bool>() ? docIn["zonas"]["cochera"].as<bool>() : zonaCochera;
        bool nPatio      = docIn["zonas"]["patio"].is<bool>() ? docIn["zonas"]["patio"].as<bool>() : zonaPatio;
        bool nSilencio   = docIn["modoSilencio"].is<bool>() ? docIn["modoSilencio"].as<bool>() : modoSilencio;
        bool nSpSala    = docIn["sirenaEnPresenciaZonas"]["sala"].is<bool>()
                            ? docIn["sirenaEnPresenciaZonas"]["sala"].as<bool>()
                            : (docIn["sirenaEnPresencia"].is<bool>() ? docIn["sirenaEnPresencia"].as<bool>() : sirenaPresenciaSala);
        bool nSpCochera = docIn["sirenaEnPresenciaZonas"]["cochera"].is<bool>()
                            ? docIn["sirenaEnPresenciaZonas"]["cochera"].as<bool>()
                            : (docIn["sirenaEnPresencia"].is<bool>() ? docIn["sirenaEnPresencia"].as<bool>() : sirenaPresenciaCochera);
        bool nSpPatio   = docIn["sirenaEnPresenciaZonas"]["patio"].is<bool>()
                            ? docIn["sirenaEnPresenciaZonas"]["patio"].as<bool>()
                            : (docIn["sirenaEnPresencia"].is<bool>() ? docIn["sirenaEnPresencia"].as<bool>() : sirenaPresenciaPatio);
        int  nDuracion   = docIn["duracionSirenaSeg"].is<int>() ? docIn["duracionSirenaSeg"].as<int>() : duracionSirenaSeg;
        int  nDurPres    = docIn["duracionSirenaPresenciaSeg"].is<int>() ? docIn["duracionSirenaPresenciaSeg"].as<int>() : duracionSirenaPresenciaSeg;
        int  nTpSala     = docIn["tiempoPresenciaContinuaSeg"]["sala"].is<int>() ? docIn["tiempoPresenciaContinuaSeg"]["sala"].as<int>() : tiempoPresenciaSalaSeg;
        int  nTpCochera  = docIn["tiempoPresenciaContinuaSeg"]["cochera"].is<int>() ? docIn["tiempoPresenciaContinuaSeg"]["cochera"].as<int>() : tiempoPresenciaCocheraSeg;
        int  nTpPatio    = docIn["tiempoPresenciaContinuaSeg"]["patio"].is<int>() ? docIn["tiempoPresenciaContinuaSeg"]["patio"].as<int>() : tiempoPresenciaPatioSeg;

        bool nHsAct = docIn["horarios"]["sala"]["activo"].is<bool>() ? docIn["horarios"]["sala"]["activo"].as<bool>() : horSala.activo;
        int  nHsOn  = parsearHoraAMinutos(docIn["horarios"]["sala"]["horaEncendido"], horSala.minEncendido);
        int  nHsOff = parsearHoraAMinutos(docIn["horarios"]["sala"]["horaApagado"], horSala.minApagado);

        bool nHcAct = docIn["horarios"]["cochera"]["activo"].is<bool>() ? docIn["horarios"]["cochera"]["activo"].as<bool>() : horCochera.activo;
        int  nHcOn  = parsearHoraAMinutos(docIn["horarios"]["cochera"]["horaEncendido"], horCochera.minEncendido);
        int  nHcOff = parsearHoraAMinutos(docIn["horarios"]["cochera"]["horaApagado"], horCochera.minApagado);

        bool nHpAct = docIn["horarios"]["patio"]["activo"].is<bool>() ? docIn["horarios"]["patio"]["activo"].as<bool>() : horPatio.activo;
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
          portENTER_CRITICAL(&cfgMux);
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
          portEXIT_CRITICAL(&cfgMux);

          guardarConfiguracionNVS();
          Serial.printf("[SYNC] Config actualizada -> silencio=%d | durSW=%d | durPres=%d | sp(S/C/P)=%d/%d/%d\n",
                        modoSilencio, duracionSirenaSeg, duracionSirenaPresenciaSeg,
                        sirenaPresenciaSala, sirenaPresenciaCochera, sirenaPresenciaPatio);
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
          } else if (cmd == "REINICIAR_ESP32") {
            Serial.println("[CMD] Reinicio remoto solicitado desde la app/web.");
            reinicioPendiente = true;
          }
        }
      }
    }
    http.end();
  }
}

// Tarea en Núcleo 0: Wi-Fi, NTP, Alertas HTTP, Capturas DVR y Sync con Render
// Nunca bloquea al Núcleo 1 (sensores locales, ESP-NOW y sirena 12V)
void tareaRedYRender(void* pvParameters) {
  for (;;) {
    unsigned long ahora = millis();

    if (WiFi.status() != WL_CONNECTED) {
      ntpSincronizado = false;
      if (ahora - ultimoReintentoWifiMs >= 30000UL) {
        ultimoReintentoWifiMs = ahora;
        Serial.println("[WIFI] Sin conexión. Reintentando en segundo plano...");
        WiFi.reconnect();
      }
      vTaskDelay(pdMS_TO_TICKS(500));
      continue;
    }

    verificarYSincronizarNtp(ahora);

    if (enviarAlertHttpPendiente) {
      portENTER_CRITICAL(&redMux);
      enviarAlertHttpPendiente = false;
      portEXIT_CRITICAL(&redMux);
      enviarAlertaARender();
    }

    if (capturarDvrPendiente) {
      String idCaptura;
      portENTER_CRITICAL(&redMux);
      capturarDvrPendiente = false;
      idCaptura = capturaAlertaId;
      portEXIT_CRITICAL(&redMux);

      capturarYSubirCanalDVR("/ISAPI/ContentMgmt/StreamingProxy/channels/502/picture", "502", idCaptura);
      capturarYSubirCanalDVR("/ISAPI/Streaming/channels/302/picture", "302", idCaptura);
    }

    if (ahora - ultimoSyncMs >= INTERVALO_SYNC_MS) {
      ultimoSyncMs = ahora;
      sincronizarConRender();
    }

    if (reinicioPendiente) {
      Serial.println("[SISTEMA] Reiniciando ESP32...");
      vTaskDelay(pdMS_TO_TICKS(300));
      ESP.restart();
    }

    vTaskDelay(pdMS_TO_TICKS(100));
  }
}

void setup() {
  setCpuFrequencyMhz(80);
  Serial.begin(115200);
  delay(500);

  pinMode(PIN_SIRENA, OUTPUT);
  digitalWrite(PIN_SIRENA, LOW);
  pinMode(PIN_SW420, INPUT);
  attachInterrupt(digitalPinToInterrupt(PIN_SW420), isrVibracionSala, RISING);
  pinMode(PIN_RADAR_SALA, INPUT);

  cargarConfiguracionNVS();

  WiFi.mode(WIFI_STA);
  WiFi.setAutoReconnect(true);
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
  } else {
    Serial.println("[WIFI] Router aún no responde. Modo local activo y reconexión en Núcleo 0.");
  }

  Serial.print("DIRECCIÓN MAC ESP32 CENTRAL: ");
  Serial.println(WiFi.macAddress());

  if (esp_now_init() == ESP_OK) {
    esp_now_register_recv_cb(onDataRecv);
    Serial.printf("Receptor ESP-NOW listo en canal %d.\n", WiFi.channel());
  }

  xTaskCreatePinnedToCore(
    tareaRedYRender,
    "TareaRedYRender",
    10240,
    NULL,
    1,
    NULL,
    0
  );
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

  // 2. Lectura por interrupción + nivel del sensor SW-420 en Puerta Principal (Sala)
  if (vibracionSalaPendiente || digitalRead(PIN_SW420) == HIGH) {
    vibracionSalaPendiente = false;
    if (ahora - ultimaVibracionSalaMs > COOLDOWN_VIBRACION_MS) {
      ultimaVibracionSalaMs = ahora;
      Serial.println("[LOCAL] Vibración detectada en Puerta Principal (Sala)");
      procesarEventoSeguridad("sala", "vibracion", "Vibración / golpe en puerta principal");
    }
  }

  // 3. Lectura local del radar HLK-LD2410C en Puerta Principal (Sala)
  // Exige tiempoPresenciaSalaSeg segundos de presencia continua (tolera microcortes < 250ms)
  if (digitalRead(PIN_RADAR_SALA) == HIGH) {
    ultimoHighRadarSalaMs = ahora;
    if (inicioPresenciaSalaMs == 0) {
      inicioPresenciaSalaMs = ahora;
    }
    unsigned long reqSalaMs = (unsigned long)tiempoPresenciaSalaSeg * 1000UL;
    if ((ahora - inicioPresenciaSalaMs >= reqSalaMs) &&
        (ultimaPresenciaSalaMs == 0 || (ahora - ultimaPresenciaSalaMs >= COOLDOWN_PRESENCIA_MS))) {
      Serial.printf("[LOCAL] Presencia continua (>=%ds) detectada por radar en Puerta Principal (Sala)\n", tiempoPresenciaSalaSeg);
      procesarEventoSeguridad("sala", "presencia", "Presencia humana detectada en puerta principal");
    }
  } else if (inicioPresenciaSalaMs != 0 && (ahora - ultimoHighRadarSalaMs > 250UL)) {
    inicioPresenciaSalaMs = 0;
  }

  // 4. Control de tiempo y patrón (continuo o intermitente) de la sirena (Núcleo 1 en tiempo real)
  actualizarPatronSirena(ahora);
  delay(10);
}