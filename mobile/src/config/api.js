export const API_BASE_URL = 'https://sistema-seguridad-esp32.onrender.com';

export async function apiRequest(endpoint, { method = 'GET', token, body } = {}) {
  const headers = {
    'Content-Type': 'application/json',
  };

  if (token) {
    headers['x-session-token'] = token;
  }

  const response = await fetch(`${API_BASE_URL}${endpoint}`, {
    method,
    headers,
    body: body ? JSON.stringify(body) : undefined,
  });

  const data = await response.json();

  if (!response.ok) {
    const err = new Error(data.error || 'Error de comunicación con el servidor');
    err.status = response.status;
    throw err;
  }

  return data;
}