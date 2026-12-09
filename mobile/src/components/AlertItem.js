import React from 'react';
import { View, Text, StyleSheet } from 'react-native';

export default function AlertItem({ item }) {
  const isRadar = item.sensor === 'radar';

  return (
    <View style={styles.row}>
      <View style={[styles.indicator, isRadar ? styles.radarDot : styles.vibDot]} />
      <View style={styles.content}>
        <View style={styles.header}>
          <Text style={styles.zone}>{item.nombreZona}</Text>
          <Text style={styles.date}>{item.fechaHora}</Text>
        </View>
        <Text style={styles.detail}>{item.detalle}</Text>
        <Text style={styles.sirenTag}>
          {item.sirenaDisparada ? 'Sirena 12V disparada' : 'Registrado en modo silencio'}
        </Text>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  row: {
    flexDirection: 'row',
    backgroundColor: '#1E293B',
    padding: 12,
    borderRadius: 10,
    marginBottom: 8,
    alignItems: 'flex-start',
  },
  indicator: {
    width: 10,
    height: 10,
    borderRadius: 5,
    marginTop: 5,
    marginRight: 10,
  },
  radarDot: {
    backgroundColor: '#F59E0B',
  },
  vibDot: {
    backgroundColor: '#EF4444',
  },
  content: {
    flex: 1,
  },
  header: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    marginBottom: 2,
  },
  zone: {
    color: '#F1F5F9',
    fontWeight: '700',
    fontSize: 14,
  },
  date: {
    color: '#94A3B8',
    fontSize: 11,
  },
  detail: {
    color: '#CBD5E1',
    fontSize: 13,
  },
  sirenTag: {
    color: '#94A3B8',
    fontSize: 11,
    marginTop: 4,
  },
});