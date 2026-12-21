require('dotenv').config();
const crypto = require('crypto');
const express = require('express');
const cors = require('cors');

let firebaseMessaging = null;
try {
  const admin = require('firebase-admin');
  if (process.env.FIREBASE_SERVICE_ACCOUNT_JSON) {
    const serviceAccount = JSON.parse(process.env.FIREBASE_SERVICE_ACCOUNT_JSON);
    if (!admin.apps.length) {
      admin.initializeApp({ credential: admin.credential.cert(serviceAccount) });
    }
    firebaseMessaging = admin.messaging();
  } else if (process.env.GOOGLE_APPLICATION_CREDENTIALS) {
    if (!admin.apps.length) {
      admin.initializeApp({ credential: admin.credential.applicationDefault() });
    }
    firebaseMessaging = admin.messaging();
  }
} catch (err) {
  console.warn('Firebase Admin no inicializado:', err.message);
}

const app = express();
app.use(cors());
app.use(express.json());

const PORT = process.env.PORT || 3000;
const APP_PIN = process.env.APP_PIN || '1234';
const ESP_API_KEY = process.env.ESP_API_KEY || 'clave_esp32_segura';
const SESSION_TTL_MS = 30 * 60 * 1000; // 30 minutos exactos

const activeSessions = new Map();
const bitacoraLogs = [];
const MAX_BITACORA_LOGS = 250;

function obtenerIpCliente(req) {
  const forwarded = req.headers['x-forwarded-for'];
  if (typeof forwarded === 'string' && forwarded.length > 0) {
    return forwarded.split(',')[0].trim();
  }
  return req.socket?.remoteAddress || 'desconocida';
}

function detectarDispositivo(req, explicitDevice) {
  const ip = obtenerIpCliente(req);
  const customDevice = explicitDevice || req.headers['x-device-info'];
  const clientType = req.headers['x-client-type'];

  if (customDevice && typeof customDevice === 'string') {
    return {
      dispositivo: customDevice.slice(0, 120),
      origen: clientType === 'mobile' ? 'mobile' : 'web',
      ip
    };
  }

  const ua = req.headers['user-agent'] || '';
  if (/Expo|okhttp|ReactNative|CFNetwork|Dalvik/i.test(ua)) {
    const os = /Android/i.test(ua) ? 'Android' : /iPhone|iPad|iOS|CFNetwork/i.test(ua) ? 'iOS' : 'Móvil';
    return {
      dispositivo: `App Móvil (${os})`,
      origen: 'mobile',
      ip
    };
  }

  if (/Mozilla|Chrome|Safari|Firefox|Edg/i.test(ua)) {
    let browser = 'Navegador';
    if (/Edg/i.test(ua)) browser = 'Edge';
    else if (/Chrome/i.test(ua)) browser = 'Chrome';
    else if (/Firefox/i.test(ua)) browser = 'Firefox';
    else if (/Safari/i.test(ua)) browser = 'Safari';

    let os = 'Desconocido';
    if (/Windows/i.test(ua)) os = 'Windows';
    else if (/Android/i.test(ua)) os = 'Android';
    else if (/iPhone|iPad/i.test(ua)) os = 'iOS';
    else if (/Mac OS/i.test(ua)) os = 'macOS';
    else if (/Linux/i.test(ua)) os = 'Linux';

    return {
      dispositivo: `Web (${browser} / ${os})`,
      origen: 'web',
      ip
    };
  }

  return {
    dispositivo: ua ? ua.slice(0, 80) : 'Cliente API',
    origen: 'api',
    ip
  };
}

function registrarLog({
  tipo,
  accion,
  detalles = '',
  dispositivo = 'Sistema',
  origen = 'sistema',
  ip = '-',
  alertaId = null,
  imagenes = null
}) {
  const ahora = new Date();
  const entry = {
    id: `${ahora.getTime()}-${Math.random().toString(36).slice(2, 7)}`,
    timestamp: ahora.toISOString(),
    fechaHora: ahora.toLocaleString('es-PE', { timeZone: 'America/Lima' }),
    tipo,
    accion,
    detalles,
    dispositivo,
    origen,
    ip
  };
  if (alertaId) entry.alertaId = String(alertaId);
  if (Array.isArray(imagenes)) entry.imagenes = imagenes;
  bitacoraLogs.unshift(entry);
  if (bitacoraLogs.length > MAX_BITACORA_LOGS) {
    bitacoraLogs.length = MAX_BITACORA_LOGS;
  }
  return entry;
}

let systemState = {
  zonas: {
    sala: true,
    cochera: true,
    patio: true
  },
  modoSilencio: false,
  sirenaEnPresencia: false,
  sirenaEnPresenciaZonas: {
    sala: false,
    cochera: false,
    patio: false
  },
  duracionSirenaSeg: 1,
  duracionSirenaPresenciaSeg: 1,
  tiempoPresenciaContinuaSeg: {
    sala: 2,
    cochera: 2,
    patio: 2
  },
  horarios: {
    sala: { activo: false, horaEncendido: '22:00', horaApagado: '06:30' },
    cochera: { activo: true, horaEncendido: '22:00', horaApagado: '06:30' },
    patio: { activo: false, horaEncendido: '23:00', horaApagado: '06:00' }
  },
  horariosActivosAhora: {
    sala: true,
    cochera: true,
    patio: true
  },
  sirenaActiva: false,
  comandoPendiente: null,
  configVersion: 1,
  ultimoLatidoEsp32: null,
  ntpOk: false,
  horaEsp32: null,
  historial: []
};

const expoPushTokens = new Set();
const fcmTokens = new Set();
const capturasMemoria = new Map();
const MAX_CAPTURAS_MEMORIA = 30;
const alertasPushEnviado = new Set();
const ultimoEnvioPushPorZona = { sala: 0, cochera: 0, patio: 0 };
const COOLDOWN_PUSH_MS = 14000;

function guardarCapturaCircular(fotoId, buffer) {
  if (capturasMemoria.size >= MAX_CAPTURAS_MEMORIA) {
    const oldestKey = capturasMemoria.keys().next().value;
    if (oldestKey) capturasMemoria.delete(oldestKey);
  }
  capturasMemoria.set(fotoId, buffer);
}

function verificarSesionApp(req, res, next) {
  const token = req.headers['x-session-token'];
  if (!token || !activeSessions.has(token)) {
    return res.status(401).json({ ok: false, error: 'Sesión inválida o expirada' });
  }

  const session = activeSessions.get(token);
  const expiresAt = typeof session === 'number' ? session : session.expiresAt;
  if (Date.now() > expiresAt) {
    activeSessions.delete(token);
    return res.status(401).json({ ok: false, error: 'Sesión expirada (30 min)' });
  }

  req.sessionInfo = typeof session === 'number' ? detectarDispositivo(req) : session;
  next();
}

function verificarEsp32(req, res, next) {
  const key = req.headers['x-esp-key'];
  if (key !== ESP_API_KEY) {
    return res.status(401).json({ ok: false, error: 'Clave de dispositivo inválida' });
  }
  next();
}

async function enviarNotificacionPush(titulo, cuerpo, datosExtra = {}, imageUrl = null) {
  if (firebaseMessaging && fcmTokens.size > 0) {
    const dataStrings = {};
    for (const [k, v] of Object.entries(datosExtra || {})) {
      if (v !== undefined && v !== null) {
        dataStrings[k] = typeof v === 'string' ? v : JSON.stringify(v);
      }
    }
    if (imageUrl) dataStrings.imageUrl = imageUrl;

    const message = {
      tokens: Array.from(fcmTokens),
      notification: {
        title: titulo,
        body: cuerpo,
        ...(imageUrl ? { imageUrl } : {})
      },
      android: {
        priority: 'high',
        notification: {
          channelId: 'alarma_security_home_v2',
          sound: 'security_home',
          ...(imageUrl ? { imageUrl } : {})
        }
      },
      data: dataStrings
    };

    try {
      await firebaseMessaging.sendEachForMulticast(message);
    } catch (err) {
      console.error('Error enviando push FCM:', err.message);
    }
  }

  if (expoPushTokens.size === 0) return;

  const mensajes = Array.from(expoPushTokens).map((token) => ({
    to: token,
    sound: 'security_home.mp3',
    priority: 'high',
    channelId: 'alarma_security_home_v2',
    title: titulo,
    body: cuerpo,
    ...(imageUrl ? { richContent: { image: imageUrl } } : {}),
    data: { ...datosExtra, ...(imageUrl ? { imageUrl } : {}) }
  }));

  try {
    await fetch('https://exp.host/--/api/v2/push/send', {
      method: 'POST',
      headers: {
        Accept: 'application/json',
        'Accept-encoding': 'gzip, deflate',
        'Content-Type': 'application/json'
      },
      body: JSON.stringify(mensajes)
    });
  } catch (err) {
    console.error('Error enviando push a Expo:', err.message);
  }
}

app.get('/health', (req, res) => {
  res.json({ ok: true, status: 'online', timestamp: new Date().toISOString() });
});

app.post('/api/auth/login', (req, res) => {
  const { pin, deviceInfo } = req.body || {};
  const infoDisp = detectarDispositivo(req, deviceInfo);

  if (pin !== APP_PIN) {
    registrarLog({
      tipo: 'AUTH',
      accion: 'Intento de acceso fallido',
      detalles: 'PIN incorrecto ingresado',
      ...infoDisp
    });
    return res.status(401).json({ ok: false, error: 'PIN incorrecto' });
  }

  const ahora = Date.now();
  for (const [t, session] of activeSessions.entries()) {
    const exp = typeof session === 'number' ? session : session.expiresAt;
    if (ahora > exp) activeSessions.delete(t);
  }

  const token = crypto.randomBytes(24).toString('hex');
  const expiresAt = ahora + SESSION_TTL_MS;
  activeSessions.set(token, { expiresAt, ...infoDisp });

  registrarLog({
    tipo: 'AUTH',
    accion: 'Inicio de sesión exitoso',
    detalles: 'Sesión válida por 30 minutos',
    ...infoDisp
  });

  return res.json({
    ok: true,
    token,
    expiresAt,
    message: 'Sesión iniciada por 30 minutos'
  });
});

app.post('/api/auth/logout', (req, res) => {
  const token = req.headers['x-session-token'];
  const session = token ? activeSessions.get(token) : null;
  const infoDisp = session && typeof session === 'object' ? session : detectarDispositivo(req);
  if (token) activeSessions.delete(token);

  registrarLog({
    tipo: 'AUTH',
    accion: 'Cierre de sesión',
    detalles: 'Sesión cerrada manualmente',
    dispositivo: infoDisp.dispositivo,
    origen: infoDisp.origen,
    ip: infoDisp.ip
  });

  res.json({ ok: true });
});

app.post('/api/push-token', verificarSesionApp, (req, res) => {
  const { token, fcmToken } = req.body || {};
  let registrado = false;

  if (token && typeof token === 'string') {
    if (token.startsWith('ExponentPushToken')) {
      expoPushTokens.add(token);
      registrado = true;
    } else {
      fcmTokens.add(token);
      registrado = true;
    }
  }
  if (fcmToken && typeof fcmToken === 'string') {
    fcmTokens.add(fcmToken);
    registrado = true;
  }

  if (registrado) {
    return res.json({
      ok: true,
      totalTokens: expoPushTokens.size + fcmTokens.size
    });
  }
  return res.status(400).json({ ok: false, error: 'Token push inválido' });
});

app.get('/api/state', verificarSesionApp, (req, res) => {
  const ahora = Date.now();
  const espOnline =
    systemState.ultimoLatidoEsp32 !== null &&
    ahora - systemState.ultimoLatidoEsp32 < 20000;

  res.json({
    ok: true,
    espOnline,
    state: systemState
  });
});

app.get('/api/logs', verificarSesionApp, (req, res) => {
  res.json({
    ok: true,
    logs: bitacoraLogs,
    total: bitacoraLogs.length
  });
});

app.post('/api/config', verificarSesionApp, (req, res) => {
  const {
    zonas,
    modoSilencio,
    sirenaEnPresencia,
    sirenaEnPresenciaZonas,
    duracionSirenaSeg,
    duracionSirenaPresenciaSeg,
    tiempoPresenciaContinuaSeg,
    horarios,
    comando
  } = req.body;

  const infoDisp = req.headers['x-device-info']
    ? detectarDispositivo(req)
    : req.sessionInfo || detectarDispositivo(req);
  const nombresZona = { sala: 'Sala', cochera: 'Cochera', patio: 'Patio' };

  if (zonas) {
    for (const z of Object.keys(zonas)) {
      if (typeof zonas[z] === 'boolean' && systemState.zonas[z] !== zonas[z]) {
        registrarLog({
          tipo: 'CONFIG',
          accion: `Zona ${nombresZona[z] || z} ${zonas[z] ? 'activada' : 'desactivada'}`,
          detalles: `Estado anterior: ${systemState.zonas[z] ? 'Activa' : 'Inactiva'} → Nuevo: ${zonas[z] ? 'Activa' : 'Inactiva'}`,
          dispositivo: infoDisp.dispositivo,
          origen: infoDisp.origen,
          ip: infoDisp.ip
        });
      }
    }
    systemState.zonas = { ...systemState.zonas, ...zonas };
  }
  if (typeof modoSilencio === 'boolean') {
    if (systemState.modoSilencio !== modoSilencio) {
      registrarLog({
        tipo: 'CONFIG',
        accion: `Modo Silencio ${modoSilencio ? 'activado' : 'desactivado'}`,
        detalles: `Modo silencio total ${modoSilencio ? 'habilitado' : 'deshabilitado'}`,
        dispositivo: infoDisp.dispositivo,
        origen: infoDisp.origen,
        ip: infoDisp.ip
      });
    }
    systemState.modoSilencio = modoSilencio;
  }
  if (sirenaEnPresenciaZonas && typeof sirenaEnPresenciaZonas === 'object') {
    ['sala', 'cochera', 'patio'].forEach((z) => {
      if (typeof sirenaEnPresenciaZonas[z] === 'boolean') {
        if (systemState.sirenaEnPresenciaZonas[z] !== sirenaEnPresenciaZonas[z]) {
          registrarLog({
            tipo: 'CONFIG',
            accion: `Sirena en presencia (${nombresZona[z] || z}) ${sirenaEnPresenciaZonas[z] ? 'activada' : 'desactivada'}`,
            detalles: sirenaEnPresenciaZonas[z]
              ? `El radar de ${nombresZona[z] || z} disparará sirena`
              : `El radar de ${nombresZona[z] || z} solo enviará notificación`,
            dispositivo: infoDisp.dispositivo,
            origen: infoDisp.origen,
            ip: infoDisp.ip
          });
        }
        systemState.sirenaEnPresenciaZonas[z] = sirenaEnPresenciaZonas[z];
      }
    });
    systemState.sirenaEnPresencia = Object.values(systemState.sirenaEnPresenciaZonas).some(Boolean);
  } else if (typeof sirenaEnPresencia === 'boolean') {
    if (systemState.sirenaEnPresencia !== sirenaEnPresencia) {
      registrarLog({
        tipo: 'CONFIG',
        accion: `Sirena en presencia (todas las zonas) ${sirenaEnPresencia ? 'activada' : 'desactivada'}`,
        detalles: sirenaEnPresencia ? 'Radares dispararán sirena' : 'Radares solo enviarán notificación',
        dispositivo: infoDisp.dispositivo,
        origen: infoDisp.origen,
        ip: infoDisp.ip
      });
    }
    systemState.sirenaEnPresencia = sirenaEnPresencia;
    systemState.sirenaEnPresenciaZonas = {
      sala: sirenaEnPresencia,
      cochera: sirenaEnPresencia,
      patio: sirenaEnPresencia
    };
  }
  if (typeof duracionSirenaSeg === 'number' && duracionSirenaSeg >= 0 && duracionSirenaSeg <= 180) {
    if (systemState.duracionSirenaSeg !== duracionSirenaSeg) {
      registrarLog({
        tipo: 'CONFIG',
        accion: 'Duración de sirena (SW-420) modificada',
        detalles: `${systemState.duracionSirenaSeg}s → ${duracionSirenaSeg}s`,
        dispositivo: infoDisp.dispositivo,
        origen: infoDisp.origen,
        ip: infoDisp.ip
      });
    }
    systemState.duracionSirenaSeg = duracionSirenaSeg;
  }
  if (
    typeof duracionSirenaPresenciaSeg === 'number' &&
    duracionSirenaPresenciaSeg >= 0 &&
    duracionSirenaPresenciaSeg <= 180
  ) {
    if (systemState.duracionSirenaPresenciaSeg !== duracionSirenaPresenciaSeg) {
      registrarLog({
        tipo: 'CONFIG',
        accion: 'Duración de sirena (Presencia) modificada',
        detalles: `${systemState.duracionSirenaPresenciaSeg}s → ${duracionSirenaPresenciaSeg}s`,
        dispositivo: infoDisp.dispositivo,
        origen: infoDisp.origen,
        ip: infoDisp.ip
      });
    }
    systemState.duracionSirenaPresenciaSeg = duracionSirenaPresenciaSeg;
  }
  if (tiempoPresenciaContinuaSeg && typeof tiempoPresenciaContinuaSeg === 'object') {
    ['sala', 'cochera', 'patio'].forEach((z) => {
      const val = tiempoPresenciaContinuaSeg[z];
      if (typeof val === 'number' && val >= 0 && val <= 15) {
        const rounded = Math.round(val);
        if (systemState.tiempoPresenciaContinuaSeg[z] !== rounded) {
          registrarLog({
            tipo: 'CONFIG',
            accion: `Tiempo de presencia continua (${nombresZona[z] || z}) modificado`,
            detalles: `${systemState.tiempoPresenciaContinuaSeg[z]}s → ${rounded}s`,
            dispositivo: infoDisp.dispositivo,
            origen: infoDisp.origen,
            ip: infoDisp.ip
          });
        }
        systemState.tiempoPresenciaContinuaSeg[z] = rounded;
      }
    });
  }
  if (horarios && typeof horarios === 'object') {
    const regexHora = /^([01]\d|2[0-3]):([0-5]\d)$/;
    ['sala', 'cochera', 'patio'].forEach((z) => {
      if (horarios[z] && typeof horarios[z] === 'object') {
        const cambios = [];
        if (typeof horarios[z].activo === 'boolean' && systemState.horarios[z].activo !== horarios[z].activo) {
          cambios.push(`programación ${horarios[z].activo ? 'activada' : 'desactivada'}`);
          systemState.horarios[z].activo = horarios[z].activo;
        }
        if (typeof horarios[z].horaEncendido === 'string' && regexHora.test(horarios[z].horaEncendido) && systemState.horarios[z].horaEncendido !== horarios[z].horaEncendido) {
          cambios.push(`encendido: ${systemState.horarios[z].horaEncendido} → ${horarios[z].horaEncendido}`);
          systemState.horarios[z].horaEncendido = horarios[z].horaEncendido;
        }
        if (typeof horarios[z].horaApagado === 'string' && regexHora.test(horarios[z].horaApagado) && systemState.horarios[z].horaApagado !== horarios[z].horaApagado) {
          cambios.push(`apagado: ${systemState.horarios[z].horaApagado} → ${horarios[z].horaApagado}`);
          systemState.horarios[z].horaApagado = horarios[z].horaApagado;
        }
        if (cambios.length > 0) {
          registrarLog({
            tipo: 'CONFIG',
            accion: `Horario de ${nombresZona[z] || z} actualizado`,
            detalles: cambios.join(' • '),
            dispositivo: infoDisp.dispositivo,
            origen: infoDisp.origen,
            ip: infoDisp.ip
          });
        }
      }
    });
  }
  if (comando === 'APAGAR_SIRENA' || comando === 'TEST_SIRENA' || comando === 'REINICIAR_ESP32') {
    systemState.comandoPendiente = comando;
    if (comando === 'APAGAR_SIRENA') {
      systemState.sirenaActiva = false;
    }
    const accionCmd =
      comando === 'TEST_SIRENA'
        ? 'Prueba de sirena enviada'
        : comando === 'REINICIAR_ESP32'
          ? 'Reinicio remoto de ESP32 solicitado'
          : 'Sirena apagada manualmente';
    registrarLog({
      tipo: 'COMANDO',
      accion: accionCmd,
      detalles: `Comando ${comando} encolado para ESP32`,
      dispositivo: infoDisp.dispositivo,
      origen: infoDisp.origen,
      ip: infoDisp.ip
    });
  }

  systemState.configVersion += 1;
  res.json({ ok: true, state: systemState });
});

app.post('/api/esp32/sync', verificarEsp32, (req, res) => {
  const {
    sirenaActiva,
    horariosActivosAhora,
    zonasNvs,
    modoSilencioNvs,
    sirenaEnPresenciaNvs,
    sirenaEnPresenciaZonasNvs,
    duracionSirenaNvs,
    duracionSirenaPresenciaNvs,
    tiempoPresenciaContinuaNvs,
    horariosNvs,
    ntpOk,
    horaEsp32,
    inicializando
  } = req.body;

  systemState.ultimoLatidoEsp32 = Date.now();
  if (typeof ntpOk === 'boolean') systemState.ntpOk = ntpOk;
  if (typeof horaEsp32 === 'string') systemState.horaEsp32 = horaEsp32;

  if (inicializando && zonasNvs) {
    systemState.zonas = zonasNvs;
    if (typeof modoSilencioNvs === 'boolean') systemState.modoSilencio = modoSilencioNvs;
    if (sirenaEnPresenciaZonasNvs && typeof sirenaEnPresenciaZonasNvs === 'object') {
      systemState.sirenaEnPresenciaZonas = {
        ...systemState.sirenaEnPresenciaZonas,
        ...sirenaEnPresenciaZonasNvs
      };
      systemState.sirenaEnPresencia = Object.values(systemState.sirenaEnPresenciaZonas).some(Boolean);
    } else if (typeof sirenaEnPresenciaNvs === 'boolean') {
      systemState.sirenaEnPresencia = sirenaEnPresenciaNvs;
      systemState.sirenaEnPresenciaZonas = {
        sala: sirenaEnPresenciaNvs,
        cochera: sirenaEnPresenciaNvs,
        patio: sirenaEnPresenciaNvs
      };
    }
    if (typeof duracionSirenaNvs === 'number') systemState.duracionSirenaSeg = duracionSirenaNvs;
    if (typeof duracionSirenaPresenciaNvs === 'number') {
      systemState.duracionSirenaPresenciaSeg = duracionSirenaPresenciaNvs;
    }
    if (tiempoPresenciaContinuaNvs && typeof tiempoPresenciaContinuaNvs === 'object') {
      ['sala', 'cochera', 'patio'].forEach((z) => {
        if (typeof tiempoPresenciaContinuaNvs[z] === 'number') {
          systemState.tiempoPresenciaContinuaSeg[z] = tiempoPresenciaContinuaNvs[z];
        }
      });
    }
    if (horariosNvs && typeof horariosNvs === 'object') {
      ['sala', 'cochera', 'patio'].forEach((z) => {
        if (horariosNvs[z]) {
          systemState.horarios[z] = { ...systemState.horarios[z], ...horariosNvs[z] };
        }
      });
    }
  }

  if (typeof sirenaActiva === 'boolean') {
    systemState.sirenaActiva = sirenaActiva;
  }
  if (horariosActivosAhora && typeof horariosActivosAhora === 'object') {
    systemState.horariosActivosAhora = {
      ...systemState.horariosActivosAhora,
      ...horariosActivosAhora
    };
  }

  const respuesta = {
    ok: true,
    configVersion: systemState.configVersion,
    zonas: systemState.zonas,
    modoSilencio: systemState.modoSilencio,
    sirenaEnPresencia: systemState.sirenaEnPresencia,
    sirenaEnPresenciaZonas: systemState.sirenaEnPresenciaZonas,
    duracionSirenaSeg: systemState.duracionSirenaSeg,
    duracionSirenaPresenciaSeg: systemState.duracionSirenaPresenciaSeg,
    tiempoPresenciaContinuaSeg: systemState.tiempoPresenciaContinuaSeg,
    horarios: systemState.horarios,
    comando: systemState.comandoPendiente
  };

  systemState.comandoPendiente = null;
  res.json(respuesta);
});

app.post('/api/esp32/alert', verificarEsp32, async (req, res) => {
  const { zona, sensor, detalle, sirenaDisparada, alertaId } = req.body;

  systemState.ultimoLatidoEsp32 = Date.now();
  if (typeof sirenaDisparada === 'boolean') {
    systemState.sirenaActiva = sirenaDisparada;
  }

  const nombresZona = {
    sala: 'Puerta Principal (Sala)',
    cochera: 'Cochera',
    patio: 'Patio'
  };

  const nombreLegible = nombresZona[zona] || zona;
  const esPresencia = sensor === 'presencia' || sensor === 'radar';
  const descripcionSensor = esPresencia
    ? 'Presencia humana detectada'
    : 'Vibración / golpe detectado';

  const idEvento = alertaId ? String(alertaId) : Date.now().toString();
  const evento = {
    id: idEvento,
    alertaId: idEvento,
    zona,
    nombreZona: nombreLegible,
    sensor,
    detalle: detalle || descripcionSensor,
    sirenaDisparada: Boolean(sirenaDisparada),
    fechaHora: new Date().toLocaleString('es-PE', { timeZone: 'America/Lima' }),
    imagenes: []
  };

  systemState.historial.unshift(evento);
  if (systemState.historial.length > 30) {
    systemState.historial.pop();
  }

  registrarLog({
    tipo: 'ALERTA',
    accion: `Alerta en ${nombreLegible}`,
    detalles: `${evento.detalle} • ${sirenaDisparada ? 'Sirena 12V activada' : 'Solo notificación'}`,
    dispositivo: 'ESP32 Central',
    origen: 'esp32',
    ip: obtenerIpCliente(req),
    alertaId: idEvento,
    imagenes: evento.imagenes
  });

  const ahora = Date.now();
  const ultimoEnvio = ultimoEnvioPushPorZona[zona] || 0;
  const estadoSirenaTexto = sirenaDisparada ? '🔊 Sirena activada' : '📲 Solo notificación';

  if (ahora - ultimoEnvio > COOLDOWN_PUSH_MS) {
    ultimoEnvioPushPorZona[zona] = ahora;
    const esperaFotoSala = zona === 'sala' && (esPresencia || sensor === 'vibracion') && Boolean(alertaId);

    if (esperaFotoSala) {
      // Esperar brevemente la captura del canal 502 para enviar una sola notificación con foto
      setTimeout(() => {
        if (!alertasPushEnviado.has(idEvento) && evento.imagenes.length === 0) {
          alertasPushEnviado.add(idEvento);
          enviarNotificacionPush(
            `🚨 Alerta en ${nombreLegible}`,
            `${evento.detalle} • ${estadoSirenaTexto}`,
            evento
          );
        }
      }, 7000);
    } else {
      alertasPushEnviado.add(idEvento);
      await enviarNotificacionPush(
        `🚨 Alerta en ${nombreLegible}`,
        `${evento.detalle} • ${estadoSirenaTexto}`,
        evento
      );
    }
  }

  res.json({ ok: true, eventoRegistrado: evento.id });
});

app.post(
  '/api/capturas',
  verificarEsp32,
  express.raw({ type: 'image/jpeg', limit: '2mb' }),
  async (req, res) => {
    const alertaId = req.headers['x-alerta-id'] ? String(req.headers['x-alerta-id']) : null;
    const zona = req.headers['x-zona'] ? String(req.headers['x-zona']) : 'sala';
    const canal = req.headers['x-canal'] ? String(req.headers['x-canal']) : 'desconocido';

    if (!Buffer.isBuffer(req.body) || req.body.length === 0) {
      return res.status(400).json({ ok: false, error: 'Imagen JPEG vacía o inválida' });
    }

    const fotoId = `${Date.now()}-${crypto.randomBytes(4).toString('hex')}`;
    guardarCapturaCircular(fotoId, req.body);

    const proto = (req.headers['x-forwarded-proto'] || req.protocol || 'https').split(',')[0].trim();
    const baseUrl = process.env.PUBLIC_BASE_URL || `${proto}://${req.get('host')}`;
    const url = `${baseUrl}/api/capturas/${fotoId}.jpg`;

    let eventoAsociado = null;
    if (alertaId) {
      eventoAsociado = systemState.historial.find(
        (e) => e.id === alertaId || e.alertaId === alertaId
      );
      if (eventoAsociado) {
        if (!Array.isArray(eventoAsociado.imagenes)) {
          eventoAsociado.imagenes = [];
        }
        eventoAsociado.imagenes.push({ canal, url });
      }

      const logAsociado = bitacoraLogs.find((l) => l.alertaId === alertaId);
      if (logAsociado) {
        if (!Array.isArray(logAsociado.imagenes)) {
          logAsociado.imagenes = [];
        }
        if (!logAsociado.imagenes.some((img) => img.url === url)) {
          logAsociado.imagenes.push({ canal, url });
        }
      }
    }

    if (canal === '502' && (!alertaId || !alertasPushEnviado.has(alertaId))) {
      if (alertaId) alertasPushEnviado.add(alertaId);
      const nombreLegible = zona === 'sala' ? 'Puerta Principal (Sala)' : zona;
      const esVib = eventoAsociado?.sensor === 'vibracion' || (alertaId && alertaId.includes('-vib-'));
      const tituloPush =
        zona === 'sala'
          ? esVib
            ? '🚨 Vibración / Golpe detectado en Sala'
            : '🚨 Presencia en Sala'
          : `🚨 Alerta en ${nombreLegible}`;
      const detalle =
        eventoAsociado?.detalle ||
        (esVib ? 'Vibración / golpe en puerta principal' : 'Presencia humana detectada');
      const estadoSirenaTexto = eventoAsociado?.sirenaDisparada
        ? '🔊 Sirena activada'
        : '📲 Solo notificación';

      await enviarNotificacionPush(
        tituloPush,
        `${detalle} • ${estadoSirenaTexto}`,
        eventoAsociado || { id: alertaId, zona, canal, imageUrl: url },
        url
      );
    }

    return res.json({ ok: true, fotoId, canal, url, bytes: req.body.length });
  }
);

app.get('/api/capturas/:fotoId.jpg', (req, res) => {
  const buffer = capturasMemoria.get(req.params.fotoId);
  if (!buffer) {
    return res.status(404).json({ ok: false, error: 'Captura no encontrada o expirada' });
  }
  res.setHeader('Content-Type', 'image/jpeg');
  res.setHeader('Cache-Control', 'public, max-age=3600');
  return res.send(buffer);
});

app.listen(PORT, () => {
  console.log(`Servidor de alarma ejecutándose en puerto ${PORT}`);
});