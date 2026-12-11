import React, { useEffect, useState } from 'react';
import LoginScreen from './components/LoginScreen';
import DashboardScreen from './components/DashboardScreen';

const SESSION_STORAGE_KEY = 'seguridad_esp32_web_session';

function loadSavedSession() {
  try {
    const raw = sessionStorage.getItem(SESSION_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (!parsed?.token || !parsed?.expiresAt || Date.now() > parsed.expiresAt) {
      sessionStorage.removeItem(SESSION_STORAGE_KEY);
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
}

export default function App() {
  const [session, setSession] = useState(() => loadSavedSession());

  const handleLoginSuccess = (newSession) => {
    setSession(newSession);
    try {
      sessionStorage.setItem(SESSION_STORAGE_KEY, JSON.stringify(newSession));
    } catch {
      // Ignore storage errors
    }
  };

  const handleLogout = () => {
    setSession(null);
    try {
      sessionStorage.removeItem(SESSION_STORAGE_KEY);
    } catch {
      // Ignore storage errors
    }
  };

  useEffect(() => {
    if (!session?.expiresAt) return;
    const msLeft = session.expiresAt - Date.now();
    if (msLeft <= 0) {
      handleLogout();
      return;
    }
    const timer = setTimeout(handleLogout, msLeft);
    return () => clearTimeout(timer);
  }, [session?.expiresAt]);

  if (!session) {
    return <LoginScreen onLoginSuccess={handleLoginSuccess} />;
  }

  return <DashboardScreen session={session} onLogout={handleLogout} />;
}
