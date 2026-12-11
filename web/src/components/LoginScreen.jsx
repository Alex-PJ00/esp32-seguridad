import React, { useState } from 'react';
import { Shield, Eye, EyeOff, Lock } from 'lucide-react';
import { apiRequest } from '../config/api';
import { getDeviceAlias, setDeviceAlias, getDeviceLabel } from '../utils/device';

export default function LoginScreen({ onLoginSuccess }) {
  const [pin, setPin] = useState('');
  const [showPin, setShowPin] = useState(false);
  const [deviceAlias, setAliasState] = useState(() => getDeviceAlias());
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');

  const handleSubmit = async (e) => {
    e.preventDefault();
    setError('');

    if (!pin.trim()) {
      setError('Ingresa el PIN de seguridad del sistema.');
      return;
    }

    setDeviceAlias(deviceAlias);
    setLoading(true);
    try {
      const data = await apiRequest('/api/auth/login', {
        method: 'POST',
        body: {
          pin: pin.trim(),
          deviceInfo: getDeviceLabel(),
        },
      });
      setPin('');
      onLoginSuccess({
        token: data.token,
        expiresAt: data.expiresAt,
      });
    } catch (err) {
      setError(err.message || 'No se pudo iniciar sesión.');
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="login-page">
      <form className="login-card" onSubmit={handleSubmit}>
        <div className="login-icon">
          <Shield size={28} />
        </div>
        <h1 className="login-title">Seguridad Hogar</h1>
        <p className="login-subtitle">Panel Web • Ingresa el PIN de acceso compartido</p>

        {error && <div className="error-banner">{error}</div>}

        <div className="field-group">
          <label className="field-label" htmlFor="pin-input">
            PIN de Seguridad
          </label>
          <div className="pin-input-wrap">
            <input
              id="pin-input"
              className="pin-input"
              type={showPin ? 'text' : 'password'}
              inputMode="numeric"
              maxLength={8}
              placeholder="••••••"
              value={pin}
              onChange={(e) => setPin(e.target.value)}
              autoFocus
            />
            <button
              type="button"
              className="pin-toggle-btn"
              onClick={() => setShowPin((v) => !v)}
              aria-label={showPin ? 'Ocultar PIN' : 'Mostrar PIN'}
            >
              {showPin ? <EyeOff size={18} /> : <Eye size={18} />}
            </button>
          </div>
        </div>

        <div className="field-group">
          <label className="field-label" htmlFor="device-alias">
            Nombre de este dispositivo (para bitácora, opcional)
          </label>
          <input
            id="device-alias"
            className="text-input"
            type="text"
            maxLength={40}
            placeholder="Ej. Laptop Sala, PC Oficina..."
            value={deviceAlias}
            onChange={(e) => setAliasState(e.target.value)}
          />
        </div>

        <button className="btn-primary" type="submit" disabled={loading}>
          <Lock size={16} />
          {loading ? 'Verificando...' : 'Ingresar al Panel'}
        </button>

        <p className="login-footer-hint">
          Sesión válida por 30 minutos • Dispositivo actual: {getDeviceLabel()}
        </p>
      </form>
    </div>
  );
}
