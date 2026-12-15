import React, { useState } from 'react';
import { View, Text, StyleSheet, Image, TouchableOpacity, Modal } from 'react-native';

export default function AlertItem({ item }) {
  const isRadar = item.sensor === 'radar' || item.sensor === 'presencia';
  const imagenes = Array.isArray(item.imagenes) ? item.imagenes : [];
  const [previewUrl, setPreviewUrl] = useState(null);

  return (
    <View style={styles.row}>
      <View style={[styles.indicator, isRadar ? styles.radarDot : styles.vibDot]} />
      <View style={styles.content}>
        <View style={styles.header}>
          <Text style={styles.zone}>{item.nombreZona || item.zona}</Text>
          <Text style={styles.date}>{item.fechaHora}</Text>
        </View>
        <Text style={styles.detail}>{item.detalle}</Text>
        <Text style={styles.sirenTag}>
          {item.sirenaDisparada ? 'Sirena 12V disparada' : 'Solo notificación'}
        </Text>

        {imagenes.length > 0 && (
          <View style={styles.thumbsRow}>
            {imagenes.map((img, idx) => (
              <TouchableOpacity
                key={`${img.canal}-${idx}`}
                style={styles.thumbCard}
                onPress={() => setPreviewUrl(img.url)}
                activeOpacity={0.85}
              >
                <Image source={{ uri: img.url }} style={styles.thumbImg} resizeMode="cover" />
                <Text style={styles.thumbLabel}>Cam {img.canal}</Text>
              </TouchableOpacity>
            ))}
          </View>
        )}
      </View>

      <Modal
        visible={Boolean(previewUrl)}
        transparent
        animationType="fade"
        onRequestClose={() => setPreviewUrl(null)}
      >
        <TouchableOpacity
          style={styles.modalBackdrop}
          activeOpacity={1}
          onPress={() => setPreviewUrl(null)}
        >
          {previewUrl && (
            <Image source={{ uri: previewUrl }} style={styles.modalImg} resizeMode="contain" />
          )}
          <Text style={styles.modalHint}>Toca para cerrar</Text>
        </TouchableOpacity>
      </Modal>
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
  thumbsRow: {
    flexDirection: 'row',
    gap: 8,
    marginTop: 10,
  },
  thumbCard: {
    flex: 1,
    backgroundColor: '#0F172A',
    borderRadius: 8,
    overflow: 'hidden',
    borderWidth: 1,
    borderColor: '#334155',
  },
  thumbImg: {
    width: '100%',
    height: 90,
  },
  thumbLabel: {
    color: '#CBD5E1',
    fontSize: 11,
    fontWeight: '600',
    textAlign: 'center',
    paddingVertical: 4,
  },
  modalBackdrop: {
    flex: 1,
    backgroundColor: 'rgba(0,0,0,0.9)',
    justifyContent: 'center',
    alignItems: 'center',
    padding: 16,
  },
  modalImg: {
    width: '100%',
    height: '75%',
  },
  modalHint: {
    color: '#94A3B8',
    fontSize: 13,
    marginTop: 14,
  },
});