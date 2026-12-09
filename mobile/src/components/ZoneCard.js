import React from 'react';
import { View, Text, Switch, StyleSheet } from 'react-native';

export default function ZoneCard({ title, subtitle, active, onToggle, disabled }) {
  return (
    <View style={[styles.card, active ? styles.cardActive : styles.cardInactive]}>
      <View style={styles.info}>
        <Text style={styles.title}>{title}</Text>
        <Text style={styles.subtitle}>{subtitle}</Text>
      </View>
      <View style={styles.right}>
        <Text style={[styles.badge, active ? styles.badgeOn : styles.badgeOff]}>
          {active ? 'ARMADA' : 'INACTIVA'}
        </Text>
        <Switch
          value={active}
          onValueChange={onToggle}
          disabled={disabled}
          trackColor={{ false: '#334155', true: '#10B981' }}
          thumbColor={active ? '#ECFDF5' : '#94A3B8'}
        />
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  card: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    backgroundColor: '#1E293B',
    padding: 16,
    borderRadius: 12,
    marginBottom: 10,
    borderWidth: 1,
  },
  cardActive: {
    borderColor: '#10B98155',
  },
  cardInactive: {
    borderColor: '#334155',
  },
  info: {
    flex: 1,
    paddingRight: 10,
  },
  title: {
    color: '#F8FAFC',
    fontSize: 16,
    fontWeight: '700',
  },
  subtitle: {
    color: '#94A3B8',
    fontSize: 12,
    marginTop: 3,
  },
  right: {
    alignItems: 'flex-end',
  },
  badge: {
    fontSize: 10,
    fontWeight: '700',
    marginBottom: 4,
  },
  badgeOn: {
    color: '#34D399',
  },
  badgeOff: {
    color: '#94A3B8',
  },
});