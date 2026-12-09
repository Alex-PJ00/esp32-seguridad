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
  PanResponder,
} from 'react-native';
import DateTimePicker from '@react-native-community/datetimepicker';
import * as Device from 'expo-device';
import * as Notifications from 'expo-notifications';
import Constants from 'expo-constants';
import { apiRequest } from '../config/api';

Notifications.setNotificationHandler({
  handleNotification: async () => ({
    shouldShowAlert: true,
    shouldPlaySound: true,
    shouldSetBadge: true,
  }),
});

async function registrarPushTokenEnServidor(sessionToken) {
  if (!Device.isDevice) return;

  if (Platform.OS === 'android') {
    await Notifications.setNotificationChannelAsync('alertas-alarma', {
      name: 'Alertas de Seguridad',
      importance: Notifications.AndroidImportance.MAX,
      vibrationPattern: [0, 300, 200, 300],
      sound: 'default',
    });
  }

  const { status: existingStatus } = await Notifications.getPermissionsAsync();
  let finalStatus = existingStatus;
  if (existingStatus !== 'granted') {
    const { status } = await Notifications.requestPermissionsAsync();
    finalStatus = status;
  }
  if (finalStatus !== 'granted') return;

  const projectId =
    Constants?.expoConfig?.extra?.eas?.projectId ?? Constants?.easConfig?.projectId;
  const pushTokenData = await Notifications.getExpoPushTokenAsync(
    projectId ? { projectId } : undefined
  );

  await apiRequest('/api/push-token', {
    method: 'POST',
    token: sessionToken,
    body: { token: pushTokenData.data },
  });
}

const ZONAS_INFO = [
  { key: 'sala', nombre: 'Puerta Principal (Sala)', sub: 'Radar humano + SW-420 (Central)' },
  { key: 'cochera', nombre: 'Cochera', sub: 'Radar humano + SW-420 (ESP-NOW)' },
  { key: 'patio', nombre: 'Patio', sub: 'Radar humano + SW-420 (ESP-NOW)' },
];

const MAX_DURACION_SEG = 20;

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
    sirenaEnPresencia: false,
    duracionSirenaSeg: 1,
    sirenaActiva: false,
    espOnline: false,
    historial: [],
  });

  const [refreshing, setRefreshing] = useState(false);
  const [zonaHorarioSel, setZonaHorarioSel] = useState('cochera');
  const [pickerVisible, setPickerVisible] = useState(null);
  const [arrastrandoSlider, setArrastrandoSlider] = useState(false);

  const sliderRef = useRef(null);
  const sliderMetricsRef = useRef({ left: 0, width: 1 });
  const ultimoValorSliderRef = useRef(state.duracionSirenaSeg);
  const updateConfigRef = useRef(null);

  useEffect(() => {
    if (!token) return;
    registrarPushTokenEnServidor(token).catch((err) => {
      console.log('Error registrando push token:', err.message);
    });
  }, [token]);

  const cargarEstado = useCallback(async () => {
    if (!token) return;
    try {
      const data = await apiRequest('/api/state', { token });
      if (data?.ok && data?.state) {
        setState((prev) => ({
          ...prev,
          zonas: data.state.zonas || prev.zonas,
          horarios: data.state.horarios || prev.horarios,
          horariosActivosAhora: data.state.horariosActivosAhora || prev.horariosActivosAhora,
          modoSilencio: Boolean(data.state.modoSilencio),
          sirenaEnPresencia: Boolean(data.state.sirenaEnPresencia),
          duracionSirenaSeg: arrastrandoSlider
            ? prev.duracionSirenaSeg
            : Math.min(MAX_DURACION_SEG, data.state.duracionSirenaSeg),
          sirenaActiva: Boolean(data.state.sirenaActiva),
          espOnline: Boolean(data.espOnline),
          historial: data.state.historial || [],
        }));
      }
    } catch (err) {
      if (err.status === 401 && onLogout) {
        onLogout();
      }
    }
  }, [token, onLogout, arrastrandoSlider]);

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
            duracionSirenaSeg: Math.min(MAX_DURACION_SEG, data.state.duracionSirenaSeg),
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

  useEffect(() => {
    updateConfigRef.current = updateConfig;
  }, [updateConfig]);

  const actualizarSegundosDesdeToque = (pageX) => {
    const { left, width } = sliderMetricsRef.current;
    if (width <= 0) return;
    const ratio = Math.max(0, Math.min(1, (pageX - left) / width));
    const segundos = Math.round(ratio * MAX_DURACION_SEG);
    ultimoValorSliderRef.current = segundos;
    setState((prev) => ({ ...prev, duracionSirenaSeg: segundos }));
  };

  const panResponder = useRef(
    PanResponder.create({
      onStartShouldSetPanResponder: () => true,
      onMoveShouldSetPanResponder: () => true,
      onPanResponderGrant: (evt) => {
        setArrastrandoSlider(true);
        const pageX = evt.nativeEvent.pageX;
        if (sliderRef.current) {
          sliderRef.current.measure((_x, _y, width, _height, pageXLeft) => {
            sliderMetricsRef.current = { left: pageXLeft, width };
            actualizarSegundosDesdeToque(pageX);
          });
        }
      },
      onPanResponderMove: (evt) => {
        actualizarSegundosDesdeToque(evt.nativeEvent.pageX);
      },
      onPanResponderRelease: () => {
        setArrastrandoSlider(false);
        if (updateConfigRef.current) {
          updateConfigRef.current({ duracionSirenaSeg: ultimoValorSliderRef.current });
        }
      },
      onPanResponderTerminate: () => {
        setArrastrandoSlider(false);
      },
    })
  ).current;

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

  const toggleSirenaEnPresencia = (valor) => {
    setState((prev) => ({ ...prev, sirenaEnPresencia: valor }));
    updateConfig({ sirenaEnPresencia: valor });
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

  const horarioActual = state.horarios[zonaHorarioSel] || {
    activo: false,
    horaEncendido: '22:00',
    horaApagado: '06:30',
  };

  const duracionClamped = Math.max(0, Math.min(MAX_DURACION_SEG, state.duracionSirenaSeg));
  const porcentajeBarra = `${(duracionClamped / MAX_DURACION_SEG) * 100}%`;

  return (
    <ScrollView
      style={styles.container}
      contentContainerStyle={styles.content}
      scrollEnabled={!arrastrandoSlider}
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
        </View>
        <TouchableOpacity style={styles.logoutBtn} onPress={onLogout}>
          <Text style={styles.logoutText}>Salir</Text>
        </TouchableOpacity>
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

        <View style={styles.zoneRow}>
          <View style={{ flex: 1 }}>
            <Text style={styles.zoneName}>Sirena con sensor de presencia</Text>
            <Text style={styles.zoneSub}>
              {state.sirenaEnPresencia
                ? 'Activada: suena sirena y envía notificación'
                : 'Apagada: los radares solo envían notificación'}
            </Text>
          </View>
          <Switch
            value={state.sirenaEnPresencia}
            onValueChange={toggleSirenaEnPresencia}
            trackColor={{ false: '#334155', true: '#0284c7' }}
            thumbColor={state.sirenaEnPresencia ? '#38bdf8' : '#94a3b8'}
          />
        </View>

        {/* Barra Horizontal de Duración 0s a 20s */}
        <View style={styles.durationSection}>
          <View style={styles.durationHeader}>
            <Text style={styles.zoneName}>Duración de Sirena</Text>
            <Text style={styles.durationBadge}>{duracionClamped} seg</Text>
          </View>

          <View
            ref={sliderRef}
            style={styles.sliderTouchArea}
            {...panResponder.panHandlers}
          >
            <View style={styles.sliderTrack}>
              <View style={[styles.sliderFill, { width: porcentajeBarra }]} />
            </View>
            <View style={[styles.sliderThumb, { left: porcentajeBarra }]} />
          </View>

          <View style={styles.sliderLabelsRow}>
            <Text style={styles.sliderLimitText}>0s</Text>
            <Text style={styles.sliderLimitText}>10s</Text>
            <Text style={styles.sliderLimitText}>20s</Text>
          </View>
        </View>

        <View style={styles.sirenActions}>
          <TouchableOpacity style={styles.testBtn} onPress={probarSirena}>
            <Text style={styles.btnText}>Probar Sirena</Text>
          </TouchableOpacity>
          <TouchableOpacity style={styles.stopBtn} onPress={detenerSirena}>
            <Text style={styles.btnText}>Apagar Sirena</Text>
          </TouchableOpacity>
        </View>
      </View>

      {/* Historial de Alertas */}
      <View style={styles.card}>
        <Text style={styles.cardTitle}>Últimas Alertas</Text>
        {state.historial.length === 0 ? (
          <Text style={styles.zoneSub}>Sin eventos recientes.</Text>
        ) : (
          state.historial.slice(0, 15).map((item) => (
            <View key={item.id} style={styles.logRow}>
              <Text style={styles.logTitle}>
                [{item.nombreZona || item.zona}] {item.detalle}
              </Text>
              <Text style={styles.logMeta}>
                {item.fechaHora} • {item.sirenaDisparada ? 'Sirena activada' : 'Solo notificación'}
              </Text>
            </View>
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