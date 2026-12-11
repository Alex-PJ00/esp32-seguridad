const DEVICE_ALIAS_KEY = 'seguridad_esp32_device_alias';

export function getDeviceAlias() {
  try {
    return localStorage.getItem(DEVICE_ALIAS_KEY) || '';
  } catch {
    return '';
  }
}

export function setDeviceAlias(alias) {
  try {
    const clean = (alias || '').trim();
    if (clean) {
      localStorage.setItem(DEVICE_ALIAS_KEY, clean);
    } else {
      localStorage.removeItem(DEVICE_ALIAS_KEY);
    }
  } catch {
    // Ignore storage errors
  }
}

export function getBrowserAndOs() {
  const ua = typeof navigator !== 'undefined' ? navigator.userAgent : '';

  let browser = 'Navegador';
  if (/Edg\//i.test(ua)) browser = 'Edge';
  else if (/OPR\//i.test(ua) || /Opera/i.test(ua)) browser = 'Opera';
  else if (/Chrome\//i.test(ua)) browser = 'Chrome';
  else if (/Firefox\//i.test(ua)) browser = 'Firefox';
  else if (/Safari\//i.test(ua)) browser = 'Safari';

  let os = 'Web';
  if (/Windows/i.test(ua)) os = 'Windows';
  else if (/Android/i.test(ua)) os = 'Android';
  else if (/iPhone|iPad|iPod/i.test(ua)) os = 'iOS';
  else if (/Mac OS X/i.test(ua)) os = 'macOS';
  else if (/Linux/i.test(ua)) os = 'Linux';

  return `${browser} / ${os}`;
}

export function getDeviceLabel() {
  const alias = getDeviceAlias();
  const base = getBrowserAndOs();
  return alias ? `Web: ${alias} (${base})` : `Web (${base})`;
}
