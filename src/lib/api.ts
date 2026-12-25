import { getGoogleAccessToken } from './googleAuth.ts';

const SESSION_KEY = 'wl_emp_session_token';

export function getStoredEmployeeToken(): string | null {
  try {
    return window.sessionStorage.getItem(SESSION_KEY);
  } catch {
    return null;
  }
}

export function setStoredEmployeeToken(token: string | null): void {
  try {
    if (token) {
      window.sessionStorage.setItem(SESSION_KEY, token);
    } else {
      window.sessionStorage.removeItem(SESSION_KEY);
    }
  } catch {
    // Ignore storage errors in restricted environments
  }
}

export async function apiFetch<T = any>(
  path: string,
  options: RequestInit & { includeGoogleToken?: boolean; bearerGoogleToken?: string | null } = {}
): Promise<T> {
  const { includeGoogleToken, bearerGoogleToken, headers, ...rest } = options;
  const mergedHeaders = new Headers(headers || {});

  if (!mergedHeaders.has('Content-Type') && rest.body && typeof rest.body === 'string') {
    mergedHeaders.set('Content-Type', 'application/json');
  }

  const empToken = getStoredEmployeeToken();
  if (empToken) {
    mergedHeaders.set('x-wl-session', empToken);
  }

  const gToken = bearerGoogleToken !== undefined ? bearerGoogleToken : getGoogleAccessToken();
  if (includeGoogleToken && gToken) {
    mergedHeaders.set('x-google-token', gToken);
  }
  if (bearerGoogleToken) {
    mergedHeaders.set('Authorization', `Bearer ${bearerGoogleToken}`);
  }

  const res = await fetch(path, {
    ...rest,
    headers: mergedHeaders,
    credentials: 'include',
  });

  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(data?.error || `เกิดข้อผิดพลาด (${res.status})`);
  }
  return data as T;
}
