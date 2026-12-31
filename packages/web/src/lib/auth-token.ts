/**
 * 轻量鉴权 Token 存储与广播，独立于 React Context 以避免循环依赖。
 */

export const STORAGE_TOKEN_KEY = 'fm_site_auth_token';
export const LEGACY_AUTH_PWD_KEY = 'fm_site_access_pwd';

type UnauthorizedListener = () => void;
const listeners = new Set<UnauthorizedListener>();

export function getAuthToken(): string {
  try {
    return localStorage.getItem(STORAGE_TOKEN_KEY)?.trim() ?? '';
  } catch {
    return '';
  }
}

export function setAuthToken(token: string): void {
  try {
    if (token.trim()) {
      localStorage.setItem(STORAGE_TOKEN_KEY, token.trim());
    } else {
      localStorage.removeItem(STORAGE_TOKEN_KEY);
    }
  } catch {
    // ignore
  }
}

export function clearAuthToken(): void {
  try {
    localStorage.removeItem(STORAGE_TOKEN_KEY);
    localStorage.removeItem(LEGACY_AUTH_PWD_KEY);
  } catch {
    // ignore
  }
}

export function authHeaders(): Record<string, string> {
  const token = getAuthToken();
  return token ? { 'x-fm-token': token } : {};
}

/** 为无法自定义 Header 的原生请求（audio src / EventSource / a href）附带 ?token=... */
export function withAuthToken(url: string): string {
  const token = getAuthToken();
  if (!token) return url;
  if (/[?&]token=/.test(url)) return url;
  const sep = url.includes('?') ? '&' : '?';
  return `${url}${sep}token=${encodeURIComponent(token)}`;
}

export function subscribeUnauthorized(fn: UnauthorizedListener): () => void {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

export function notifyUnauthorized(): void {
  clearAuthToken();
  for (const fn of listeners) {
    fn();
  }
}
