import React, { useState, useEffect, useCallback, useRef } from 'react';
import {
  View,
  Text,
  StyleSheet,
  ScrollView,
  Switch,
  TouchableOpacity,
  Alert,
  RefreshControl,
  Platform,
} from 'react-native';
import DateTimePicker from '@react-native-community/datetimepicker';
import * as Device from 'expo-device';
import * as Notifications from 'expo-notifications';
import Constants from 'expo-constants';
import { apiRequest } from '../config/api';
import DurationSlider from '../components/DurationSlider';
import AlertItem from '../components/AlertItem';
import { ALARM_CHANNEL_ID, setupNotificationChannelAsync } from '../utils/notifications';

async function registrarPushTokenEnServidor(sessionToken) {
  if (!Device.isDevice) return;

  await setupNotificationChannelAsync();

  const { status: existingStatus } = await Notifications.getPermissionsAsync();
  let finalStatus = existingStatus;
  if (existingStatus !== 'granted') {
    const { status } = await Notifications.requestPermissionsAsync();
    finalStatus = status;
  }
  if (finalStatus !== 'granted') return;

  const projectId =
    Constants?.expoConfig?.extra?.eas?.projectId ?? Constants?.easConfig?.projectId;
  let expoToken = null;
  let fcmToken = null;

  try {
    const pushTokenData = await Notifications.getExpoPushTokenAsync(
      projectId ? { projectId } : undefined
    );
    expoToken = pushTokenData?.data || null;
  } catch (err) {
    console.log('Aviso Expo Push Token:', err.message);
  }

  try {
    const deviceTokenData = await Notifications.getDevicePushTokenAsync();
    if (deviceTokenData?.data && typeof deviceTokenData.data === 'string') {
      fcmToken = deviceTokenData.data;
    }
  } catch (err) {
    console.log('Aviso Device FCM Token:', err.message);
  }

  if (expoToken || fcmToken) {
    await apiRequest('/api/push-token', {
      method: 'POST',
      token: sessionToken,
      body: {
        ...(expoToken ? { token: expoToken } : {}),
        ...(fcmToken ? { fcmToken } : {}),
      },
    });
  }
}

const ZONAS_INFO = [
  { key: 'sala', nombre: 'Puerta Principal (Sala)', sub: 'Radar humano (>=2s) + SW-420 (Central)' },
  { key: 'cochera', nombre: 'Cochera', sub: 'Solo radar humano HLK-LD2410C >=2s (ESP-NOW)' },
  { key: 'patio', nombre: 'Patio', sub: 'Radar humano (>=2s) + SW-420 (ESP-NOW)' },
];

const MAX_DURACION_SEG = 20;
const MAX_PRESENCIA_CONTINUA_SEG = 10;

export default function DashboardScreen({ session, onLogout }) {
  const token = session?.token;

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

  const [refreshing, setRefreshing] = useState(false);
  const [zonaHorarioSel, setZonaHorarioSel] = useState('cochera');
  const [pickerVisible, setPickerVisible] = useState(null);
  const [arrastrandoSlider, setArrastrandoSlider] = useState(false);
  const [arrastrandoSliderPresencia, setArrastrandoSliderPresencia] = useState(false);
  const [arrastrandoTpZona, setArrastrandoTpZona] = useState(null);
  const lastMutationAtRef = useRef(0);

  useEffect(() => {
    if (!token) return;
    registrarPushTokenEnServidor(token).catch((err) => {
      console.log('Error registrando push token:', err.message);
    });

    const subscription = Notifications.addNotificationReceivedListener((notification) => {
      const trigger = notification?.request?.trigger;
      if (Platform.OS === 'android' && trigger?.channelId !== ALARM_CHANNEL_ID) {
        setupNotificationChannelAsync().catch(() => {});
      }
    });

    return () => subscription.remove();
  }, [token]);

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
          duracionSirenaSeg: arrastrandoSlider
            ? prev.duracionSirenaSeg
            : Math.min(MAX_DURACION_SEG, data.state.duracionSirenaSeg ?? 1),
          duracionSirenaPresenciaSeg: arrastrandoSliderPresencia
            ? prev.duracionSirenaPresenciaSeg
            : Math.min(MAX_DURACION_SEG, data.state.duracionSirenaPresenciaSeg ?? 1),
          tiempoPresenciaContinuaSeg: {
            sala:
              arrastrandoTpZona === 'sala'
                ? prev.tiempoPresenciaContinuaSeg.sala
                : Math.min(
                    MAX_PRESENCIA_CONTINUA_SEG,
                    data.state.tiempoPresenciaContinuaSeg?.sala ?? 2
                  ),
            cochera:
              arrastrandoTpZona === 'cochera'
                ? prev.tiempoPresenciaContinuaSeg.cochera
                : Math.min(
                    MAX_PRESENCIA_CONTINUA_SEG,
                    data.state.tiempoPresenciaContinuaSeg?.cochera ?? 2
                  ),
            patio:
              arrastrandoTpZona === 'patio'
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
  }, [token, onLogout, arrastrandoSlider, arrastrandoSliderPresencia, arrastrandoTpZona]);

  useEffect(() => {
    cargarEstado();
    const timer = setInterval(cargarEstado, 4000);
    return () => clearInterval(timer);
  }, [cargarEstado]);

  const onRefresh = async () => {
    setRefreshing(true);
    await cargarEstado();
    setRefreshing(false);
  };

  const updateConfig = useCallback(
    async (payload) => {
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
      } catch (err) {
        if (err.status === 401 && onLogout) {
          onLogout();
          return;
        }
        Alert.alert('Error de red', err.message || 'No se pudo enviar la configuración al servidor.');
      }
    },
    [token, onLogout]
  );

  const toggleZona = (zonaKey, valor) => {
    setState((prev) => ({
      ...prev,
      zonas: { ...prev.zonas, [zonaKey]: valor },
    }));
    updateConfig({ zonas: { [zonaKey]: valor } });
  };

  const toggleModoSilencio = (valor) => {
    setState((prev) => ({ ...prev, modoSilencio: valor }));
    updateConfig({ modoSilencio: valor });
  };

  const toggleSirenaEnPresenciaZona = (zonaKey, valor) => {
    setState((prev) => ({
      ...prev,
      sirenaEnPresenciaZonas: {
        ...prev.sirenaEnPresenciaZonas,
        [zonaKey]: valor,
      },
    }));
    updateConfig({ sirenaEnPresenciaZonas: { [zonaKey]: valor } });
  };

  const toggleHorarioZona = (valor) => {
    setState((prev) => ({
      ...prev,
      horarios: {
        ...prev.horarios,
        [zonaHorarioSel]: {
          ...prev.horarios[zonaHorarioSel],
          activo: valor,
        },
      },
    }));
    updateConfig({
      horarios: {
        [zonaHorarioSel]: { activo: valor },
      },
    });
  };

  const horaStringADate = (hhmm) => {
    const [h, m] = (hhmm || '22:00').split(':').map(Number);
    const d = new Date();
    d.setHours(h || 0, m || 0, 0, 0);
    return d;
  };

  const onSelectHora = (event, selectedDate) => {
    const tipo = pickerVisible;
    if (Platform.OS === 'android') setPickerVisible(null);
    if (!selectedDate || event.type === 'dismissed') return;

    const hh = String(selectedDate.getHours()).padStart(2, '0');
    const mm = String(selectedDate.getMinutes()).padStart(2, '0');
    const nuevaHora = `${hh}:${mm}`;

    const campo = tipo === 'encendido' ? 'horaEncendido' : 'horaApagado';

    setState((prev) => ({
      ...prev,
      horarios: {
        ...prev.horarios,
        [zonaHorarioSel]: {
          ...prev.horarios[zonaHorarioSel],
          [campo]: nuevaHora,
        },
      },
    }));

    updateConfig({
      horarios: {
        [zonaHorarioSel]: { [campo]: nuevaHora },
      },
    });
  };

  const probarSirena = async () => {
    await updateConfig({ comando: 'TEST_SIRENA' });
    Alert.alert('Prueba enviada', 'La sirena sonará en unos segundos.');
  };

  const detenerSirena = async () => {
    await updateConfig({ comando: 'APAGAR_SIRENA' });
    setState((prev) => ({ ...prev, sirenaActiva: false }));
  };

  const reiniciarEsp32 = () => {
    Alert.alert(
      'Reiniciar ESP32 Central',
      '¿Seguro que deseas reiniciar remotamente el ESP32? Tardará unos segundos en volver a estar en línea.',
      [
        { text: 'Cancelar', style: 'cancel' },
        {
          text: 'Reiniciar',
          style: 'destructive',
          onPress: async () => {
            await updateConfig({ comando: 'REINICIAR_ESP32' });
            Alert.alert('Reinicio enviado', 'El ESP32 Central se reiniciará en unos segundos.');
          },
        },
      ]
    );
  };

  const horarioActual = state.horarios[zonaHorarioSel] || {
    activo: false,
    horaEncendido: '22:00',
    horaApagado: '06:30',
  };

  return (
    <ScrollView
      style={styles.container}
      contentContainerStyle={styles.content}
      scrollEnabled={!arrastrandoSlider && !arrastrandoSliderPresencia && !arrastrandoTpZona}
      refreshControl={<RefreshControl refreshing={refreshing} onRefresh={onRefresh} tintColor="#38bdf8" />}
    >
      {/* Cabecera */}
      <View style={styles.header}>
        <View>
          <Text style={styles.title}>Seguridad Hogar</Text>
          <View style={styles.statusRow}>
            <View
              style={[
                styles.dot,
                { backgroundColor: state.espOnline ? '#22c55e' : '#ef4444' },
              ]}
            />
            <Text style={styles.statusText}>
              {state.espOnline ? 'ESP32 Central En Línea' : 'ESP32 Central Desconectado'}
            </Text>
          </View>
          {state.espOnline && (
            <Text
              style={[
                styles.scheduleTag,
                { color: state.ntpOk ? '#38bdf8' : '#f59e0b', marginTop: 3 },
              ]}
            >
              {state.ntpOk
                ? `🕒 Hora ESP32 (NTP): ${state.horaEsp32 || '--:--'}`
                : '⚠️ Sin hora NTP (reintentando...)'}
            </Text>
          )}
        </View>
        <View style={{ flexDirection: 'row', gap: 8 }}>
          <TouchableOpacity style={styles.logoutBtn} onPress={reiniciarEsp32}>
            <Text style={{ color: '#fbbf24', fontWeight: '600' }}>Reiniciar</Text>
          </TouchableOpacity>
          <TouchableOpacity style={styles.logoutBtn} onPress={onLogout}>
            <Text style={styles.logoutText}>Salir</Text>
          </TouchableOpacity>
        </View>
      </View>

      {/* Zonas de Seguridad */}
      <View style={styles.card}>
        <Text style={styles.cardTitle}>Zonas de Protección</Text>
        {ZONAS_INFO.map((z) => {
          const enHorario = state.horariosActivosAhora?.[z.key] ?? true;
          const usaHorario = state.horarios?.[z.key]?.activo ?? false;
          return (
            <View key={z.key} style={styles.zoneRow}>
              <View style={{ flex: 1 }}>
                <Text style={styles.zoneName}>{z.nombre}</Text>
                <Text style={styles.zoneSub}>{z.sub}</Text>
                {usaHorario && (
                  <Text style={[styles.scheduleTag, { color: enHorario ? '#22c55e' : '#f59e0b' }]}>
                    {enHorario
                      ? `● En horario activo (${state.horarios[z.key].horaEncendido} - ${state.horarios[z.key].horaApagado})`
                      : `○ En reposo por horario (${state.horarios[z.key].horaEncendido} - ${state.horarios[z.key].horaApagado})`}
                  </Text>
                )}
              </View>
              <Switch
                value={state.zonas[z.key]}
                onValueChange={(val) => toggleZona(z.key, val)}
                trackColor={{ false: '#334155', true: '#0284c7' }}
                thumbColor={state.zonas[z.key] ? '#38bdf8' : '#94a3b8'}
              />
            </View>
          );
        })}
      </View>

      {/* Horario Automático Individual por ESP32 / Zona */}
      <View style={styles.card}>
        <Text style={styles.cardTitle}>Horario Automático por Zona</Text>
        <Text style={styles.cardSub}>
          Define en qué horas se activa cada ESP32 de forma independiente.
        </Text>

        <View style={styles.tabsRow}>
          {[
            { key: 'sala', label: 'Sala' },
            { key: 'cochera', label: 'Cochera' },
            { key: 'patio', label: 'Patio' },
          ].map((tab) => {
            const selected = zonaHorarioSel === tab.key;
            const activoBadge = state.horarios[tab.key]?.activo;
            return (
              <TouchableOpacity
                key={tab.key}
                style={[styles.tabBtn, selected && styles.tabBtnActive]}
                onPress={() => setZonaHorarioSel(tab.key)}
              >
                <Text style={[styles.tabText, selected && styles.tabTextActive]}>
                  {tab.label} {activoBadge ? '●' : ''}
                </Text>
              </TouchableOpacity>
            );
          })}
        </View>

        <View style={styles.zoneRow}>
          <View style={{ flex: 1 }}>
            <Text style={styles.zoneName}>
              Programar {zonaHorarioSel.charAt(0).toUpperCase() + zonaHorarioSel.slice(1)}
            </Text>
            <Text style={styles.zoneSub}>
              {horarioActual.activo
                ? 'Solo alertará dentro del rango elegido'
                : 'Desactivado (vigila las 24 horas)'}
            </Text>
          </View>
          <Switch
            value={horarioActual.activo}
            onValueChange={toggleHorarioZona}
            trackColor={{ false: '#334155', true: '#0284c7' }}
            thumbColor={horarioActual.activo ? '#38bdf8' : '#94a3b8'}
          />
        </View>

        {horarioActual.activo && (
          <View style={styles.timeRow}>
            <TouchableOpacity
              style={styles.timeBox}
              onPress={() => setPickerVisible('encendido')}
            >
              <Text style={styles.timeLabel}>Activar desde</Text>
              <Text style={styles.timeValue}>{horarioActual.horaEncendido}</Text>
            </TouchableOpacity>

            <TouchableOpacity
              style={styles.timeBox}
              onPress={() => setPickerVisible('apagado')}
            >
              <Text style={styles.timeLabel}>Desactivar a las</Text>
              <Text style={styles.timeValue}>{horarioActual.horaApagado}</Text>
            </TouchableOpacity>
          </View>
        )}

        {pickerVisible && (
          <DateTimePicker
            value={horaStringADate(
              pickerVisible === 'encendido'
                ? horarioActual.horaEncendido
                : horarioActual.horaApagado
            )}
            mode="time"
            is24Hour={true}
            display="default"
            onChange={onSelectHora}
          />
        )}
      </View>

      {/* Control de Sirena 12V */}
      <View style={styles.card}>
        <Text style={styles.cardTitle}>Control de Sirena (12V)</Text>

        <View style={styles.zoneRow}>
          <View style={{ flex: 1 }}>
            <Text style={styles.zoneName}>Modo Silencio Total</Text>
            <Text style={styles.zoneSub}>Silencia todos los sensores (vibración y radar)</Text>
          </View>
          <Switch
            value={state.modoSilencio}
            onValueChange={toggleModoSilencio}
            trackColor={{ false: '#334155', true: '#d97706' }}
            thumbColor={state.modoSilencio ? '#fbbf24' : '#94a3b8'}
          />
        </View>

        <View style={styles.durationSection}>
          <Text style={styles.zoneName}>Sirena con sensor de presencia (por zona)</Text>
          <Text style={[styles.zoneSub, { marginBottom: 6 }]}>
            Activa la sirena física por radar solo en las zonas que elijas; las demás solo envían notificación.
          </Text>
          {ZONAS_INFO.map((z) => {
            const activa = Boolean(state.sirenaEnPresenciaZonas?.[z.key]);
            return (
              <View key={`pres-${z.key}`} style={styles.zoneRow}>
                <View style={{ flex: 1 }}>
                  <Text style={styles.zoneName}>{z.nombre}</Text>
                  <Text style={styles.zoneSub}>
                    {activa
                      ? 'Activada: suena sirena y envía notificación'
                      : 'Solo notificación (sin sirena)'}
                  </Text>
                </View>
                <Switch
                  value={activa}
                  onValueChange={(val) => toggleSirenaEnPresenciaZona(z.key, val)}
                  trackColor={{ false: '#334155', true: '#0284c7' }}
                  thumbColor={activa ? '#38bdf8' : '#94a3b8'}
                />
              </View>
            );
          })}
        </View>

        {/* Barras de Duración Independientes (0s a 20s) */}
        <DurationSlider
          label="Duración Sirena (Vibración SW-420)"
          subtitle="Tiempo de sonido al detectar vibración o golpe"
          value={state.duracionSirenaSeg}
          maxSeconds={MAX_DURACION_SEG}
          accentColor="#38bdf8"
          fillColor="#0284c7"
          onDragChange={setArrastrandoSlider}
          onChange={(seg) => setState((prev) => ({ ...prev, duracionSirenaSeg: seg }))}
          onCommit={(seg) => updateConfig({ duracionSirenaSeg: seg })}
        />

        <DurationSlider
          label="Duración Sirena (Presencia / Radar)"
          subtitle={
            Object.values(state.sirenaEnPresenciaZonas || {}).some(Boolean)
              ? 'Tiempo de sonido en zonas con sirena por presencia activa'
              : 'Activa al menos una zona de presencia arriba para usarla'
          }
          value={state.duracionSirenaPresenciaSeg}
          maxSeconds={MAX_DURACION_SEG}
          accentColor="#fbbf24"
          fillColor="#d97706"
          disabled={!Object.values(state.sirenaEnPresenciaZonas || {}).some(Boolean)}
          onDragChange={setArrastrandoSliderPresencia}
          onChange={(seg) => setState((prev) => ({ ...prev, duracionSirenaPresenciaSeg: seg }))}
          onCommit={(seg) => updateConfig({ duracionSirenaPresenciaSeg: seg })}
        />

        <View style={styles.sirenActions}>
          <TouchableOpacity style={styles.testBtn} onPress={probarSirena}>
            <Text style={styles.btnText}>Probar Sirena</Text>
          </TouchableOpacity>
          <TouchableOpacity style={styles.stopBtn} onPress={detenerSirena}>
            <Text style={styles.btnText}>Apagar Sirena</Text>
          </TouchableOpacity>
        </View>
      </View>

      {/* Tiempo de Presencia Continua por Sensor */}
      <View style={styles.card}>
        <Text style={styles.cardTitle}>Tiempo de Presencia Continua</Text>
        <Text style={styles.cardSub}>
          Segundos continuos que debe detectar el radar antes de disparar alerta (0s = inmediato).
        </Text>
        {ZONAS_INFO.map((z) => (
          <DurationSlider
            key={`tp-${z.key}`}
            label={z.nombre}
            value={state.tiempoPresenciaContinuaSeg?.[z.key] ?? 2}
            maxSeconds={MAX_PRESENCIA_CONTINUA_SEG}
            accentColor="#34d399"
            fillColor="#059669"
            onDragChange={(dragging) => setArrastrandoTpZona(dragging ? z.key : null)}
            onChange={(seg) =>
              setState((prev) => ({
                ...prev,
                tiempoPresenciaContinuaSeg: {
                  ...prev.tiempoPresenciaContinuaSeg,
                  [z.key]: seg,
                },
              }))
            }
            onCommit={(seg) => updateConfig({ tiempoPresenciaContinuaSeg: { [z.key]: seg } })}
          />
        ))}
      </View>

      {/* Historial de Alertas */}
      <View style={styles.card}>
        <Text style={styles.cardTitle}>Últimas Alertas</Text>
        {state.historial.length === 0 ? (
          <Text style={styles.zoneSub}>Sin eventos recientes.</Text>
        ) : (
          state.historial.slice(0, 15).map((item) => (
            <AlertItem key={item.id} item={item} />
          ))
        )}
      </View>
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: '#0f172a' },
  content: { padding: 16, paddingBottom: 36 },
  header: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    marginTop: 28,
    marginBottom: 16,
  },
  title: { fontSize: 22, fontWeight: '700', color: '#f8fafc' },
  statusRow: { flexDirection: 'row', alignItems: 'center', marginTop: 4 },
  dot: { width: 8, height: 8, borderRadius: 4, marginRight: 6 },
  statusText: { color: '#94a3b8', fontSize: 13 },
  logoutBtn: {
    backgroundColor: '#1e293b',
    paddingHorizontal: 12,
    paddingVertical: 8,
    borderRadius: 8,
  },
  logoutText: { color: '#f87171', fontWeight: '600' },
  card: {
    backgroundColor: '#1e293b',
    borderRadius: 14,
    padding: 16,
    marginBottom: 14,
  },
  cardTitle: { fontSize: 16, fontWeight: '700', color: '#f1f5f9', marginBottom: 8 },
  cardSub: { fontSize: 12, color: '#94a3b8', marginBottom: 12 },
  zoneRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingVertical: 10,
    borderBottomWidth: 1,
    borderBottomColor: '#334155',
  },
  zoneName: { color: '#f8fafc', fontSize: 15, fontWeight: '600' },
  zoneSub: { color: '#94a3b8', fontSize: 12, marginTop: 2 },
  scheduleTag: { fontSize: 11, fontWeight: '600', marginTop: 4 },
  tabsRow: {
    flexDirection: 'row',
    backgroundColor: '#0f172a',
    borderRadius: 10,
    padding: 4,
    marginBottom: 10,
  },
  tabBtn: {
    flex: 1,
    paddingVertical: 8,
    alignItems: 'center',
    borderRadius: 8,
  },
  tabBtnActive: { backgroundColor: '#0284c7' },
  tabText: { color: '#94a3b8', fontWeight: '600', fontSize: 13 },
  tabTextActive: { color: '#ffffff' },
  timeRow: {
    flexDirection: 'row',
    gap: 10,
    marginTop: 12,
  },
  timeBox: {
    flex: 1,
    backgroundColor: '#0f172a',
    padding: 12,
    borderRadius: 10,
    alignItems: 'center',
  },
  timeLabel: { color: '#94a3b8', fontSize: 12 },
  timeValue: { color: '#38bdf8', fontSize: 20, fontWeight: '700', marginTop: 4 },
  durationSection: { marginTop: 14 },
  durationHeader: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    marginBottom: 8,
  },
  durationBadge: { color: '#38bdf8', fontWeight: '700', fontSize: 15 },
  sliderTouchArea: {
    height: 36,
    justifyContent: 'center',
    marginHorizontal: 8,
  },
  sliderTrack: {
    height: 8,
    backgroundColor: '#0f172a',
    borderRadius: 4,
    overflow: 'hidden',
  },
  sliderFill: {
    height: '100%',
    backgroundColor: '#0284c7',
  },
  sliderThumb: {
    position: 'absolute',
    width: 22,
    height: 22,
    borderRadius: 11,
    backgroundColor: '#38bdf8',
    marginLeft: -11,
    borderWidth: 2,
    borderColor: '#f8fafc',
    elevation: 3,
  },
  sliderLabelsRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    paddingHorizontal: 6,
    marginTop: 2,
  },
  sliderLimitText: {
    color: '#64748b',
    fontSize: 11,
    fontWeight: '600',
  },
  sirenActions: { flexDirection: 'row', gap: 10, marginTop: 16 },
  testBtn: {
    flex: 1,
    backgroundColor: '#0284c7',
    padding: 12,
    borderRadius: 10,
    alignItems: 'center',
  },
  stopBtn: {
    flex: 1,
    backgroundColor: '#dc2626',
    padding: 12,
    borderRadius: 10,
    alignItems: 'center',
  },
  btnText: { color: '#ffffff', fontWeight: '700', fontSize: 14 },
  logRow: {
    paddingVertical: 8,
    borderBottomWidth: 1,
    borderBottomColor: '#334155',
  },
  logTitle: { color: '#f1f5f9', fontSize: 13, fontWeight: '600' },
  logMeta: { color: '#94a3b8', fontSize: 11, marginTop: 2 },
});