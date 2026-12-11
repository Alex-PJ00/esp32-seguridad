import React, { useRef } from 'react';
import { View, Text, StyleSheet, PanResponder } from 'react-native';

export default function DurationSlider({
  label,
  subtitle,
  value,
  maxSeconds = 20,
  accentColor = '#38bdf8',
  fillColor = '#0284c7',
  disabled = false,
  onChange,
  onDragChange,
  onCommit,
}) {
  const sliderRef = useRef(null);
  const metricsRef = useRef({ left: 0, width: 1 });
  const lastValueRef = useRef(value);
  const callbacksRef = useRef({ onChange, onDragChange, onCommit });
  callbacksRef.current = { onChange, onDragChange, onCommit };

  const updateFromTouch = (pageX) => {
    const { left, width } = metricsRef.current;
    if (width <= 0) return;
    const ratio = Math.max(0, Math.min(1, (pageX - left) / width));
    const segundos = Math.round(ratio * maxSeconds);
    lastValueRef.current = segundos;
    if (callbacksRef.current.onChange) {
      callbacksRef.current.onChange(segundos);
    }
  };

  const panResponder = useRef(
    PanResponder.create({
      onStartShouldSetPanResponder: () => true,
      onMoveShouldSetPanResponder: () => true,
      onPanResponderGrant: (evt) => {
        if (callbacksRef.current.onDragChange) {
          callbacksRef.current.onDragChange(true);
        }
        const pageX = evt.nativeEvent.pageX;
        if (sliderRef.current) {
          sliderRef.current.measure((_x, _y, width, _height, pageXLeft) => {
            metricsRef.current = { left: pageXLeft, width };
            updateFromTouch(pageX);
          });
        }
      },
      onPanResponderMove: (evt) => {
        updateFromTouch(evt.nativeEvent.pageX);
      },
      onPanResponderRelease: () => {
        if (callbacksRef.current.onDragChange) {
          callbacksRef.current.onDragChange(false);
        }
        if (callbacksRef.current.onCommit) {
          callbacksRef.current.onCommit(lastValueRef.current);
        }
      },
      onPanResponderTerminate: () => {
        if (callbacksRef.current.onDragChange) {
          callbacksRef.current.onDragChange(false);
        }
      },
    })
  ).current;

  const clamped = Math.max(0, Math.min(maxSeconds, value ?? 0));
  const porcentajeBarra = `${(clamped / maxSeconds) * 100}%`;

  return (
    <View style={[styles.section, disabled && styles.sectionDimmed]}>
      <View style={styles.header}>
        <View style={{ flex: 1, paddingRight: 8 }}>
          <Text style={styles.label}>{label}</Text>
          {subtitle ? <Text style={styles.subtitle}>{subtitle}</Text> : null}
        </View>
        <Text style={[styles.badge, { color: accentColor }]}>{clamped} seg</Text>
      </View>

      <View ref={sliderRef} style={styles.touchArea} {...panResponder.panHandlers}>
        <View style={styles.track}>
          <View style={[styles.fill, { width: porcentajeBarra, backgroundColor: fillColor }]} />
        </View>
        <View
          style={[
            styles.thumb,
            { left: porcentajeBarra, backgroundColor: accentColor },
          ]}
        />
      </View>

      <View style={styles.labelsRow}>
        <Text style={styles.limitText}>0s</Text>
        <Text style={styles.limitText}>{Math.round(maxSeconds / 2)}s</Text>
        <Text style={styles.limitText}>{maxSeconds}s</Text>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  section: { marginTop: 14 },
  sectionDimmed: { opacity: 0.65 },
  header: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    marginBottom: 8,
  },
  label: { color: '#f8fafc', fontSize: 15, fontWeight: '600' },
  subtitle: { color: '#94a3b8', fontSize: 12, marginTop: 2 },
  badge: { fontWeight: '700', fontSize: 15 },
  touchArea: {
    height: 36,
    justifyContent: 'center',
    marginHorizontal: 8,
  },
  track: {
    height: 8,
    backgroundColor: '#0f172a',
    borderRadius: 4,
    overflow: 'hidden',
  },
  fill: {
    height: '100%',
  },
  thumb: {
    position: 'absolute',
    width: 22,
    height: 22,
    borderRadius: 11,
    marginLeft: -11,
    borderWidth: 2,
    borderColor: '#f8fafc',
    elevation: 3,
  },
  labelsRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    paddingHorizontal: 6,
    marginTop: 2,
  },
  limitText: {
    color: '#64748b',
    fontSize: 11,
    fontWeight: '600',
  },
});
