import { getDeviceLabel } from '../utils/device';

export const API_BASE_URL =
  import.meta.env.VITE_API_BASE_URL || 'https://sistema-seguridad-esp32.onrender.com';

export async function apiRequest(endpoint, { method = 'GET', token, body } = {}) {
  const headers = {
    'Content-Type': 'application/json',
    'x-device-info': getDeviceLabel(),
    'x-client-type': 'web',
  };

  if (token) {
    headers['x-session-token'] = token;
  }

  const response = await fetch(`${API_BASE_URL}${endpoint}`, {
    method,
    headers,
    body: body ? JSON.stringify(body) : undefined,
  });

  let data = {};
  try {
    data = await response.json();
  } catch {
    data = {};
  }

  if (!response.ok) {
    const err = new Error(data.error || `Error ${response.status} del servidor`);
    err.status = response.status;
    throw err;
  }

  return data;
}
