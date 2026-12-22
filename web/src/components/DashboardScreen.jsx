import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  Shield,
  LogOut,
  RefreshCw,
  Clock,
  Volume2,
  VolumeX,
  BellRing,
  Sliders,
  FileText,
  Radio,
} from 'lucide-react';
import { apiRequest } from '../config/api';
import { getDeviceLabel } from '../utils/device';
import AuditLogPanel from './AuditLogPanel';

const ZONAS_INFO = [
  { key: 'sala', nombre: 'Puerta Principal (Sala)', sub: 'Radar humano (>=2s) + SW-420 (Central)' },
  { key: 'cochera', nombre: 'Cochera', sub: 'Solo radar humano HLK-LD2410C >=2s (ESP-NOW)' },
  { key: 'patio', nombre: 'Patio', sub: 'Radar humano (>=2s) + SW-420 (ESP-NOW)' },
];

const MAX_DURACION_SEG = 20;
const MAX_PRESENCIA_CONTINUA_SEG = 10;

function formatRemaining(expiresAt) {
  if (!expiresAt) return '30m';
  const diff = Math.max(0, expiresAt - Date.now());
  const mins = Math.floor(diff / 60000);
  const secs = Math.floor((diff % 60000) / 1000);
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
}

export default function DashboardScreen({ session, onLogout }) {
  const token = session?.token;

  const [activeTab, setActiveTab] = useState('control');
  const [state, setState] = useState({
    zonas: { sala: true, cochera: true, patio: true },
    horarios: {
      sala: { activo: false, horaEncendido: '22:00', horaApagado: '06:30' },
      cochera: { activo: true, horaEncendido: '22:00', horaApagado: '06:30' },
      patio: { activo: false, horaEncendido: '23:00', horaApagado: '06:00' },
    },
    horariosActivosAhora: { sala: true, cochera: true, patio: true },
    modoSilencio: false,
    sirenaEnPresenciaZonas: { sala: false, cochera: false, patio: false },
    duracionSirenaSeg: 1,
    duracionSirenaPresenciaSeg: 1,
    tiempoPresenciaContinuaSeg: { sala: 2, cochera: 2, patio: 2 },
    sirenaActiva: false,
    espOnline: false,
    ntpOk: false,
    horaEsp32: null,
    historial: [],
  });

  const [zonaHorarioSel, setZonaHorarioSel] = useState('cochera');
  const [sliderDragging, setSliderDragging] = useState(false);
  const [sliderPresenciaDragging, setSliderPresenciaDragging] = useState(false);
  const [tpDraggingZona, setTpDraggingZona] = useState(null);
  const [refreshing, setRefreshing] = useState(false);
  const [toast, setToast] = useState('');
  const [remainingText, setRemainingText] = useState(() => formatRemaining(session?.expiresAt));

  const [serverLogs, setServerLogs] = useState([]);
  const [serverLogsSupported, setServerLogsSupported] = useState(true);
  const [localFallbackLogs, setLocalFallbackLogs] = useState(() => [
    {
      id: `local-login-${Date.now()}`,
      fechaHora: new Date().toLocaleString('es-PE', { timeZone: 'America/Lima' }),
      tipo: 'AUTH',
      accion: 'Inicio de sesión exitoso',
      detalles: 'Sesión web iniciada',
      dispositivo: getDeviceLabel(),
      origen: 'web',
      ip: 'local',
    },
  ]);

  const toastTimerRef = useRef(null);
  const lastMutationAtRef = useRef(0);

  const showToast = useCallback((msg) => {
    setToast(msg);
    if (toastTimerRef.current) clearTimeout(toastTimerRef.current);
    toastTimerRef.current = setTimeout(() => setToast(''), 3200);
  }, []);

  const appendLocalLog = useCallback((tipo, accion, detalles = '') => {
    const entry = {
      id: `local-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      fechaHora: new Date().toLocaleString('es-PE', { timeZone: 'America/Lima' }),
      tipo,
      accion,
      detalles,
      dispositivo: getDeviceLabel(),
      origen: 'web',
      ip: 'local',
    };
    setLocalFallbackLogs((prev) => [entry, ...prev].slice(0, 150));
  }, []);

  useEffect(() => {
    const timer = setInterval(() => {
      setRemainingText(formatRemaining(session?.expiresAt));
    }, 1000);
    return () => clearInterval(timer);
  }, [session?.expiresAt]);

  const cargarEstado = useCallback(async () => {
    if (!token) return;
    const reqStartedAt = Date.now();
    try {
      const data = await apiRequest('/api/state', { token });
      if (reqStartedAt < lastMutationAtRef.current) return;
      if (data?.ok && data?.state) {
        setState((prev) => ({
          ...prev,
          zonas: data.state.zonas || prev.zonas,
          horarios: data.state.horarios || prev.horarios,
          horariosActivosAhora: data.state.horariosActivosAhora || prev.horariosActivosAhora,
          modoSilencio: Boolean(data.state.modoSilencio),
          sirenaEnPresenciaZonas: data.state.sirenaEnPresenciaZonas || {
            sala: Boolean(data.state.sirenaEnPresencia),
            cochera: Boolean(data.state.sirenaEnPresencia),
            patio: Boolean(data.state.sirenaEnPresencia),
          },
          duracionSirenaSeg: sliderDragging
            ? prev.duracionSirenaSeg
            : Math.min(MAX_DURACION_SEG, data.state.duracionSirenaSeg ?? 1),
          duracionSirenaPresenciaSeg: sliderPresenciaDragging
            ? prev.duracionSirenaPresenciaSeg
            : Math.min(MAX_DURACION_SEG, data.state.duracionSirenaPresenciaSeg ?? 1),
          tiempoPresenciaContinuaSeg: {
            sala:
              tpDraggingZona === 'sala'
                ? prev.tiempoPresenciaContinuaSeg.sala
                : Math.min(
                    MAX_PRESENCIA_CONTINUA_SEG,
                    data.state.tiempoPresenciaContinuaSeg?.sala ?? 2
                  ),
            cochera:
              tpDraggingZona === 'cochera'
                ? prev.tiempoPresenciaContinuaSeg.cochera
                : Math.min(
                    MAX_PRESENCIA_CONTINUA_SEG,
                    data.state.tiempoPresenciaContinuaSeg?.cochera ?? 2
                  ),
            patio:
              tpDraggingZona === 'patio'
                ? prev.tiempoPresenciaContinuaSeg.patio
                : Math.min(
                    MAX_PRESENCIA_CONTINUA_SEG,
                    data.state.tiempoPresenciaContinuaSeg?.patio ?? 2
                  ),
          },
          sirenaActiva: Boolean(data.state.sirenaActiva),
          espOnline: Boolean(data.espOnline),
          ntpOk: Boolean(data.state.ntpOk),
          horaEsp32: data.state.horaEsp32 || null,
          historial: data.state.historial || [],
        }));
      }
    } catch (err) {
      if (err.status === 401 && onLogout) {
        onLogout();
      }
    }
  }, [token, onLogout, sliderDragging, sliderPresenciaDragging, tpDraggingZona]);

  const cargarLogs = useCallback(async () => {
    if (!token) return;
    try {
      const data = await apiRequest('/api/logs', { token });
      if (data?.ok && Array.isArray(data.logs)) {
        setServerLogs(data.logs);
        setServerLogsSupported(true);
      }
    } catch (err) {
      if (err.status === 401 && onLogout) {
        onLogout();
        return;
      }
      if (err.status === 404) {
        setServerLogsSupported(false);
      }
    }
  }, [token, onLogout]);

  useEffect(() => {
    cargarEstado();
    cargarLogs();
    const timer = setInterval(() => {
      cargarEstado();
      cargarLogs();
    }, 4000);
    return () => clearInterval(timer);
  }, [cargarEstado, cargarLogs]);

  const handleManualRefresh = async () => {
    setRefreshing(true);
    await Promise.all([cargarEstado(), cargarLogs()]);
    setRefreshing(false);
  };

  const updateConfig = useCallback(
    async (payload, logMeta) => {
      if (!token) return;
      lastMutationAtRef.current = Date.now();
      try {
        const data = await apiRequest('/api/config', {
          method: 'POST',
          token,
          body: payload,
        });
        if (data?.ok && data?.state) {
          setState((prev) => ({
            ...prev,
            ...data.state,
            duracionSirenaSeg: Math.min(MAX_DURACION_SEG, data.state.duracionSirenaSeg ?? 1),
            duracionSirenaPresenciaSeg: Math.min(
              MAX_DURACION_SEG,
              data.state.duracionSirenaPresenciaSeg ?? 1
            ),
          }));
        }
        if (logMeta) {
          appendLocalLog(logMeta.tipo, logMeta.accion, logMeta.detalles);
        }
        cargarLogs();
      } catch (err) {
        if (err.status === 401 && onLogout) {
          onLogout();
          return;
        }
        showToast(err.message || 'Error al enviar configuración');
      }
    },
    [token, onLogout, appendLocalLog, cargarLogs, showToast]
  );

  const handleLogoutClick = async () => {
    try {
      await apiRequest('/api/auth/logout', { method: 'POST', token });
    } catch {
      // Ignore network errors on logout
    }
    onLogout();
  };

  const toggleZona = (zonaKey, valor) => {
    const nombre = ZONAS_INFO.find((z) => z.key === zonaKey)?.nombre || zonaKey;
    setState((prev) => ({
      ...prev,
      zonas: { ...prev.zonas, [zonaKey]: valor },
    }));
    updateConfig(
      { zonas: { [zonaKey]: valor } },
      {
        tipo: 'CONFIG',
        accion: `Zona ${nombre} ${valor ? 'activada' : 'desactivada'}`,
        detalles: `Nuevo estado: ${valor ? 'Activa' : 'Inactiva'}`,
      }
    );
  };

  const toggleModoSilencio = (valor) => {
    setState((prev) => ({ ...prev, modoSilencio: valor }));
    updateConfig(
      { modoSilencio: valor },
      {
        tipo: 'CONFIG',
        accion: `Modo Silencio ${valor ? 'activado' : 'desactivado'}`,
        detalles: valor ? 'Sensores silenciados' : 'Sirena habilitada según configuración',
      }
    );
  };

  const toggleSirenaEnPresenciaZona = (zonaKey, valor) => {
    const nombre = ZONAS_INFO.find((z) => z.key === zonaKey)?.nombre || zonaKey;
    setState((prev) => ({
      ...prev,
      sirenaEnPresenciaZonas: {
        ...prev.sirenaEnPresenciaZonas,
        [zonaKey]: valor,
      },
    }));
    updateConfig(
      { sirenaEnPresenciaZonas: { [zonaKey]: valor } },
      {
        tipo: 'CONFIG',
        accion: `Sirena en presencia (${nombre}) ${valor ? 'activada' : 'desactivada'}`,
        detalles: valor
          ? `El radar de ${nombre} disparará sirena`
          : `El radar de ${nombre} solo enviará notificación`,
      }
    );
  };

  const toggleHorarioZona = (valor) => {
    setState((prev) => ({
      ...prev,
      horarios: {
        ...prev.horarios,
        [zonaHorarioSel]: { ...prev.horarios[zonaHorarioSel], activo: valor },
      },
    }));
    updateConfig(
      { horarios: { [zonaHorarioSel]: { activo: valor } } },
      {
        tipo: 'CONFIG',
        accion: `Horario de ${zonaHorarioSel} ${valor ? 'activado' : 'desactivado'}`,
        detalles: `Rango: ${state.horarios[zonaHorarioSel]?.horaEncendido} - ${state.horarios[zonaHorarioSel]?.horaApagado}`,
      }
    );
  };

  const changeHorarioHora = (campo, nuevaHora) => {
    if (!nuevaHora) return;
    setState((prev) => ({
      ...prev,
      horarios: {
        ...prev.horarios,
        [zonaHorarioSel]: { ...prev.horarios[zonaHorarioSel], [campo]: nuevaHora },
      },
    }));
    updateConfig(
      { horarios: { [zonaHorarioSel]: { [campo]: nuevaHora } } },
      {
        tipo: 'CONFIG',
        accion: `Horario de ${zonaHorarioSel} actualizado`,
        detalles: `${campo === 'horaEncendido' ? 'Encendido' : 'Apagado'}: ${nuevaHora}`,
      }
    );
  };

  const commitDuracionSirena = (segundos) => {
    setSliderDragging(false);
    updateConfig(
      { duracionSirenaSeg: segundos },
      {
        tipo: 'CONFIG',
        accion: 'Duración de sirena (SW-420) modificada',
        detalles: `Nueva duración: ${segundos} seg`,
      }
    );
  };

  const commitDuracionSirenaPresencia = (segundos) => {
    setSliderPresenciaDragging(false);
    updateConfig(
      { duracionSirenaPresenciaSeg: segundos },
      {
        tipo: 'CONFIG',
        accion: 'Duración de sirena (Presencia) modificada',
        detalles: `Nueva duración: ${segundos} seg`,
      }
    );
  };

  const commitTiempoPresenciaZona = (zonaKey, segundos) => {
    const nombre = ZONAS_INFO.find((z) => z.key === zonaKey)?.nombre || zonaKey;
    setTpDraggingZona(null);
    updateConfig(
      { tiempoPresenciaContinuaSeg: { [zonaKey]: segundos } },
      {
        tipo: 'CONFIG',
        accion: `Tiempo de presencia continua (${nombre}) modificado`,
        detalles: `Nuevo tiempo: ${segundos} seg`,
      }
    );
  };

  const probarSirena = async () => {
    await updateConfig(
      { comando: 'TEST_SIRENA' },
      {
        tipo: 'COMANDO',
        accion: 'Prueba de sirena enviada',
        detalles: 'Comando TEST_SIRENA enviado a ESP32',
      }
    );
    showToast('Prueba enviada: la sirena sonará en unos segundos.');
  };

  const detenerSirena = async () => {
    await updateConfig(
      { comando: 'APAGAR_SIRENA' },
      {
        tipo: 'COMANDO',
        accion: 'Sirena apagada manualmente',
        detalles: 'Comando APAGAR_SIRENA enviado a ESP32',
      }
    );
    setState((prev) => ({ ...prev, sirenaActiva: false }));
    showToast('Comando de apagado de sirena enviado.');
  };

  const reiniciarEsp32 = async () => {
    const ok = window.confirm(
      '¿Seguro que deseas reiniciar remotamente el ESP32 Central? Tardará unos segundos en reconectar.'
    );
    if (!ok) return;
    await updateConfig(
      { comando: 'REINICIAR_ESP32' },
      {
        tipo: 'COMANDO',
        accion: 'Reinicio remoto de ESP32 solicitado',
        detalles: 'Comando REINICIAR_ESP32 enviado a ESP32',
      }
    );
    showToast('Reinicio enviado: el ESP32 se reiniciará en unos segundos.');
  };

  const horarioActual = state.horarios[zonaHorarioSel] || {
    activo: false,
    horaEncendido: '22:00',
    horaApagado: '06:30',
  };

  const duracionClamped = Math.max(0, Math.min(MAX_DURACION_SEG, state.duracionSirenaSeg));
  const duracionPresenciaClamped = Math.max(
    0,
    Math.min(MAX_DURACION_SEG, state.duracionSirenaPresenciaSeg)
  );
  const anyPresenciaSirenaActiva = Object.values(state.sirenaEnPresenciaZonas || {}).some(Boolean);
  const logsToDisplay = serverLogsSupported ? serverLogs : localFallbackLogs;

  return (
    <div className="app-shell">
      <header className="topbar">
        <div className="topbar-title-row">
          <div className="brand-badge">
            <Shield size={22} />
          </div>
          <div>
            <h1>Seguridad Hogar • ESP32</h1>
            <div className="status-line">
              <span className={`status-dot ${state.espOnline ? 'online' : 'offline'}`} />
              <span>
                {state.espOnline ? 'ESP32 Central En Línea' : 'ESP32 Central Desconectado'}
              </span>
              {state.espOnline && (
                <span
                  style={{
                    color: state.ntpOk ? '#38bdf8' : '#f59e0b',
                    fontWeight: 600,
                    fontSize: 12,
                  }}
                >
                  {state.ntpOk
                    ? `• 🕒 ${state.horaEsp32 || '--:--'} NTP`
                    : '• ⚠️ Sin hora NTP'}
                </span>
              )}
              {state.sirenaActiva && <span className="siren-active-pill">SIRENA ACTIVA</span>}
            </div>
          </div>
        </div>

        <div className="topbar-actions">
          <span className="session-pill" title="Tiempo restante de sesión">
            <Clock size={14} />
            Sesión: {remainingText}
          </span>
          <button
            className="btn-ghost"
            style={{ borderColor: 'rgba(245, 158, 11, 0.45)', color: '#fbbf24' }}
            onClick={reiniciarEsp32}
            title="Reiniciar ESP32 Central de forma remota"
          >
            <RefreshCw size={15} />
            Reiniciar ESP32
          </button>
          <button className="btn-ghost" onClick={handleManualRefresh} disabled={refreshing}>
            <RefreshCw size={15} />
            {refreshing ? 'Actualizando...' : 'Actualizar'}
          </button>
          <button className="btn-danger-ghost" onClick={handleLogoutClick}>
            <LogOut size={15} />
            Salir
          </button>
        </div>
      </header>

      <nav className="nav-tabs">
        <button
          className={`nav-tab ${activeTab === 'control' ? 'active' : ''}`}
          onClick={() => setActiveTab('control')}
        >
          <Sliders size={16} />
          Panel de Control
        </button>
        <button
          className={`nav-tab ${activeTab === 'logs' ? 'active' : ''}`}
          onClick={() => setActiveTab('logs')}
        >
          <FileText size={16} />
          Bitácora de Logs
          <span className="count-badge">{logsToDisplay.length}</span>
        </button>
      </nav>

      {activeTab === 'control' ? (
        <div className="dashboard-grid">
          {/* Zonas de Protección */}
          <section className="card">
            <div className="card-header">
              <h2 className="card-title">
                <Radio size={18} />
                Zonas de Protección
              </h2>
            </div>
            <div className="zone-list">
              {ZONAS_INFO.map((z) => {
                const enHorario = state.horariosActivosAhora?.[z.key] ?? true;
                const usaHorario = state.horarios?.[z.key]?.activo ?? false;
                const activa = Boolean(state.zonas[z.key]);
                return (
                  <div key={z.key} className={`zone-item ${activa ? 'active' : ''}`}>
                    <div>
                      <div className="zone-name">{z.nombre}</div>
                      <div className="zone-sub">{z.sub}</div>
                      {usaHorario && (
                        <div className={`schedule-tag ${enHorario ? 'on' : 'off'}`}>
                          {enHorario
                            ? `● En horario activo (${state.horarios[z.key].horaEncendido} - ${state.horarios[z.key].horaApagado})`
                            : `○ En reposo por horario (${state.horarios[z.key].horaEncendido} - ${state.horarios[z.key].horaApagado})`}
                        </div>
                      )}
                    </div>
                    <label className="switch">
                      <input
                        type="checkbox"
                        checked={activa}
                        onChange={(e) => toggleZona(z.key, e.target.checked)}
                      />
                      <span className="slider-toggle" />
                    </label>
                  </div>
                );
              })}
            </div>
          </section>

          {/* Horario Automático por Zona */}
          <section className="card">
            <div className="card-header">
              <h2 className="card-title">
                <Clock size={18} />
                Horario Automático por Zona
              </h2>
            </div>
            <p className="card-sub">
              Define en qué horas se activa cada ESP32 de forma independiente.
            </p>

            <div className="seg-tabs">
              {[
                { key: 'sala', label: 'Sala' },
                { key: 'cochera', label: 'Cochera' },
                { key: 'patio', label: 'Patio' },
              ].map((tab) => {
                const selected = zonaHorarioSel === tab.key;
                const activoBadge = state.horarios[tab.key]?.activo;
                return (
                  <button
                    key={tab.key}
                    type="button"
                    className={`seg-btn ${selected ? 'active' : ''}`}
                    onClick={() => setZonaHorarioSel(tab.key)}
                  >
                    {tab.label} {activoBadge ? '●' : ''}
                  </button>
                );
              })}
            </div>

            <div className="zone-item">
              <div>
                <div className="zone-name">
                  Programar {zonaHorarioSel.charAt(0).toUpperCase() + zonaHorarioSel.slice(1)}
                </div>
                <div className="zone-sub">
                  {horarioActual.activo
                    ? 'Solo alertará dentro del rango elegido'
                    : 'Desactivado (vigila las 24 horas)'}
                </div>
              </div>
              <label className="switch">
                <input
                  type="checkbox"
                  checked={Boolean(horarioActual.activo)}
                  onChange={(e) => toggleHorarioZona(e.target.checked)}
                />
                <span className="slider-toggle" />
              </label>
            </div>

            {horarioActual.activo && (
              <div className="time-grid">
                <div className="time-box">
                  <label htmlFor="hora-encendido">Activar desde</label>
                  <input
                    id="hora-encendido"
                    type="time"
                    value={horarioActual.horaEncendido || '22:00'}
                    onChange={(e) => changeHorarioHora('horaEncendido', e.target.value)}
                  />
                </div>
                <div className="time-box">
                  <label htmlFor="hora-apagado">Desactivar a las</label>
                  <input
                    id="hora-apagado"
                    type="time"
                    value={horarioActual.horaApagado || '06:30'}
                    onChange={(e) => changeHorarioHora('horaApagado', e.target.value)}
                  />
                </div>
              </div>
            )}
          </section>

          {/* Control de Sirena 12V */}
          <section className="card">
            <div className="card-header">
              <h2 className="card-title">
                <Volume2 size={18} />
                Control de Sirena (12V)
              </h2>
            </div>

            <div className="zone-list">
              <div className="zone-item">
                <div>
                  <div className="zone-name">Modo Silencio Total</div>
                  <div className="zone-sub">Silencia todos los sensores (vibración y radar)</div>
                </div>
                <label className="switch">
                  <input
                    type="checkbox"
                    checked={state.modoSilencio}
                    onChange={(e) => toggleModoSilencio(e.target.checked)}
                  />
                  <span className="slider-toggle warning" />
                </label>
              </div>

              <div className="range-section" style={{ marginTop: 0 }}>
                <div className="zone-name" style={{ marginBottom: 4 }}>
                  Sirena con sensor de presencia (por zona)
                </div>
                <div className="zone-sub" style={{ marginBottom: 10 }}>
                  Activa la sirena por radar solo en las zonas que elijas; las demás solo envían notificación.
                </div>
                <div className="zone-list">
                  {ZONAS_INFO.map((z) => {
                    const activa = Boolean(state.sirenaEnPresenciaZonas?.[z.key]);
                    return (
                      <div key={`pres-${z.key}`} className={`zone-item ${activa ? 'active' : ''}`}>
                        <div>
                          <div className="zone-name">{z.nombre}</div>
                          <div className="zone-sub">
                            {activa
                              ? 'Activada: suena sirena y envía notificación'
                              : 'Solo notificación (sin sirena)'}
                          </div>
                        </div>
                        <label className="switch">
                          <input
                            type="checkbox"
                            checked={activa}
                            onChange={(e) => toggleSirenaEnPresenciaZona(z.key, e.target.checked)}
                          />
                          <span className="slider-toggle" />
                        </label>
                      </div>
                    );
                  })}
                </div>
              </div>
            </div>

            <div className="range-section">
              <div className="range-header">
                <div>
                  <span className="zone-name">Duración Sirena (Vibración SW-420)</span>
                  <div className="zone-sub">Tiempo de sonido al detectar vibración o golpe</div>
                </div>
                <span className="duration-badge">{duracionClamped} seg</span>
              </div>
              <input
                className="range-input"
                type="range"
                min={0}
                max={MAX_DURACION_SEG}
                step={1}
                value={duracionClamped}
                onMouseDown={() => setSliderDragging(true)}
                onTouchStart={() => setSliderDragging(true)}
                onChange={(e) =>
                  setState((prev) => ({ ...prev, duracionSirenaSeg: Number(e.target.value) }))
                }
                onMouseUp={(e) => commitDuracionSirena(Number(e.target.value))}
                onTouchEnd={(e) => commitDuracionSirena(Number(e.target.value))}
              />
              <div className="range-labels">
                <span>0s</span>
                <span>10s</span>
                <span>20s</span>
              </div>
            </div>

            <div
              className="range-section"
              style={{ opacity: anyPresenciaSirenaActiva ? 1 : 0.65 }}
            >
              <div className="range-header">
                <div>
                  <span className="zone-name">Duración Sirena (Presencia / Radar)</span>
                  <div className="zone-sub">
                    {anyPresenciaSirenaActiva
                      ? 'Tiempo de sonido en zonas con sirena por presencia activa'
                      : 'Activa al menos una zona de presencia arriba para usarla'}
                  </div>
                </div>
                <span
                  className="duration-badge"
                  style={{
                    background: 'rgba(245, 158, 11, 0.16)',
                    color: '#fbbf24',
                  }}
                >
                  {duracionPresenciaClamped} seg
                </span>
              </div>
              <input
                className="range-input"
                style={{ accentColor: '#fbbf24' }}
                type="range"
                min={0}
                max={MAX_DURACION_SEG}
                step={1}
                value={duracionPresenciaClamped}
                onMouseDown={() => setSliderPresenciaDragging(true)}
                onTouchStart={() => setSliderPresenciaDragging(true)}
                onChange={(e) =>
                  setState((prev) => ({
                    ...prev,
                    duracionSirenaPresenciaSeg: Number(e.target.value),
                  }))
                }
                onMouseUp={(e) => commitDuracionSirenaPresencia(Number(e.target.value))}
                onTouchEnd={(e) => commitDuracionSirenaPresencia(Number(e.target.value))}
              />
              <div className="range-labels">
                <span>0s</span>
                <span>10s</span>
                <span>20s</span>
              </div>
            </div>

            <div className="siren-actions">
              <button type="button" className="btn-test" onClick={probarSirena}>
                <Volume2 size={16} />
                Probar Sirena
              </button>
              <button type="button" className="btn-stop" onClick={detenerSirena}>
                <VolumeX size={16} />
                Apagar Sirena
              </button>
            </div>
          </section>

          {/* Tiempo de Presencia Continua por Sensor */}
          <section className="card">
            <div className="card-header">
              <h2 className="card-title">
                <Clock size={18} />
                Tiempo de Presencia Continua
              </h2>
            </div>
            <p className="card-sub">
              Segundos continuos que debe detectar cada radar antes de disparar alerta (0s = inmediato).
            </p>
            {ZONAS_INFO.map((z) => {
              const val = Math.max(
                0,
                Math.min(MAX_PRESENCIA_CONTINUA_SEG, state.tiempoPresenciaContinuaSeg?.[z.key] ?? 2)
              );
              return (
                <div key={`tp-${z.key}`} className="range-section">
                  <div className="range-header">
                    <span className="zone-name">{z.nombre}</span>
                    <span
                      className="duration-badge"
                      style={{
                        background: 'rgba(16, 185, 129, 0.16)',
                        color: '#34d399',
                      }}
                    >
                      {val} seg
                    </span>
                  </div>
                  <input
                    className="range-input"
                    style={{ accentColor: '#34d399' }}
                    type="range"
                    min={0}
                    max={MAX_PRESENCIA_CONTINUA_SEG}
                    step={1}
                    value={val}
                    onMouseDown={() => setTpDraggingZona(z.key)}
                    onTouchStart={() => setTpDraggingZona(z.key)}
                    onChange={(e) => {
                      const next = Number(e.target.value);
                      setState((prev) => ({
                        ...prev,
                        tiempoPresenciaContinuaSeg: {
                          ...prev.tiempoPresenciaContinuaSeg,
                          [z.key]: next,
                        },
                      }));
                    }}
                    onMouseUp={(e) => commitTiempoPresenciaZona(z.key, Number(e.target.value))}
                    onTouchEnd={(e) => commitTiempoPresenciaZona(z.key, Number(e.target.value))}
                  />
                  <div className="range-labels">
                    <span>0s</span>
                    <span>5s</span>
                    <span>10s</span>
                  </div>
                </div>
              );
            })}
          </section>

          {/* Últimas Alertas */}
          <section className="card">
            <div className="card-header">
              <h2 className="card-title">
                <BellRing size={18} />
                Últimas Alertas
              </h2>
            </div>
            {state.historial.length === 0 ? (
              <p className="zone-sub">Sin eventos recientes.</p>
            ) : (
              <div className="alert-list">
                {state.historial.slice(0, 15).map((item) => {
                  const isRadar = item.sensor === 'radar' || item.sensor === 'presencia';
                  return (
                    <div key={item.id} className="alert-row">
                      <span className={`alert-dot ${isRadar ? 'radar' : 'vib'}`} />
                      <div style={{ flex: 1 }}>
                        <div className="zone-name">
                          [{item.nombreZona || item.zona}] {item.detalle}
                        </div>
                        <div className="zone-sub">
                          {item.fechaHora} •{' '}
                          {item.sirenaDisparada ? 'Sirena 12V activada' : 'Solo notificación'}
                        </div>
                        {Array.isArray(item.imagenes) && item.imagenes.length > 0 && (
                          <div style={{ display: 'flex', gap: 8, marginTop: 8, flexWrap: 'wrap' }}>
                            {item.imagenes.map((img, idx) => (
                              <a
                                key={`${img.canal}-${idx}`}
                                href={img.url}
                                target="_blank"
                                rel="noopener noreferrer"
                                title={`Abrir captura canal ${img.canal} en tamaño completo`}
                                style={{
                                  display: 'inline-flex',
                                  flexDirection: 'column',
                                  textDecoration: 'none',
                                  background: '#0f172a',
                                  border: '1px solid #334155',
                                  borderRadius: 8,
                                  overflow: 'hidden',
                                  width: 120,
                                }}
                              >
                                <img
                                  src={img.url}
                                  alt={`Canal ${img.canal}`}
                                  style={{
                                    width: '100%',
                                    height: 72,
                                    objectFit: 'cover',
                                    display: 'block',
                                  }}
                                />
                                <span
                                  style={{
                                    fontSize: 11,
                                    fontWeight: 600,
                                    color: '#38bdf8',
                                    textAlign: 'center',
                                    padding: '3px 6px',
                                  }}
                                >
                                  Cam {img.canal}
                                </span>
                              </a>
                            ))}
                          </div>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </section>
        </div>
      ) : (
        <AuditLogPanel logs={logsToDisplay} serverLogsSupported={serverLogsSupported} />
      )}

      {toast && <div className="toast">{toast}</div>}
    </div>
  );
}
