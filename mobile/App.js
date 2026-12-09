import React, { useState, useEffect, useCallback } from 'react';
import { View, ActivityIndicator } from 'react-native';
import { StatusBar } from 'expo-status-bar';
import AsyncStorage from '@react-native-async-storage/async-storage';
import LoginScreen from './src/screens/LoginScreen';
import DashboardScreen from './src/screens/DashboardScreen';
import { apiRequest } from './src/config/api';

const STORAGE_SESSION_KEY = '@alarma_user_session';

export default function App() {
  const [session, setSession] = useState(null); // { token, expiresAt }
  const [loading, setLoading] = useState(true);

  const handleLogout = useCallback(async () => {
    setSession((current) => {
      if (current?.token) {
        apiRequest('/api/auth/logout', {
          method: 'POST',
          token: current.token,
        }).catch(() => {});
      }
      return null;
    });
    await AsyncStorage.removeItem(STORAGE_SESSION_KEY);
  }, []);

  useEffect(() => {
    AsyncStorage.getItem(STORAGE_SESSION_KEY)
      .then((raw) => {
        if (raw) {
          const parsed = JSON.parse(raw);
          if (parsed?.token && parsed?.expiresAt && Date.now() < parsed.expiresAt) {
            setSession(parsed);
          } else {
            AsyncStorage.removeItem(STORAGE_SESSION_KEY);
          }
        }
      })
      .finally(() => setLoading(false));
  }, []);

  // Temporizador exacto para cerrar la sesión al cumplirse los 30 minutos
  useEffect(() => {
    if (!session?.expiresAt) return;

    const msRestantes = session.expiresAt - Date.now();
    if (msRestantes <= 0) {
      handleLogout();
      return;
    }

    const timeout = setTimeout(() => {
      handleLogout();
    }, msRestantes);

    return () => clearTimeout(timeout);
  }, [session, handleLogout]);

  const handleLoginSuccess = async (sessionData) => {
    await AsyncStorage.setItem(STORAGE_SESSION_KEY, JSON.stringify(sessionData));
    setSession(sessionData);
  };

  if (loading) {
    return (
      <View style={{ flex: 1, backgroundColor: '#0F172A', justifyContent: 'center' }}>
        <ActivityIndicator size="large" color="#38BDF8" />
      </View>
    );
  }

  return (
    <>
      <StatusBar style="light" />
      {session ? (
        <DashboardScreen session={session} onLogout={handleLogout} />
      ) : (
        <LoginScreen onLoginSuccess={handleLoginSuccess} />
      )}
    </>
  );
}