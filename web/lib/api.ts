function resolveApiBase(): string {
  if (process.env.NEXT_PUBLIC_API_URL) {
    return process.env.NEXT_PUBLIC_API_URL.replace(/\/$/, '');
  }
  if (process.env.NEXT_PUBLIC_WS_URL) {
    return process.env.NEXT_PUBLIC_WS_URL
      .replace(/^wss:\/\//, 'https://')
      .replace(/^ws:\/\//, 'http://')
      .replace(/\/$/, '');
  }
  return 'http://localhost:3001';
}

export const API_BASE = resolveApiBase();

export function getPasscode(): string {
  if (typeof window === 'undefined') return '';
  return localStorage.getItem('vinxa_passcode') || '';
}

export function setPasscode(code: string): void {
  if (typeof window !== 'undefined') {
    localStorage.setItem('vinxa_passcode', code);
    // Clear cached token if passcode changes
    sessionStorage.removeItem('vinxa_token');
  }
}

export function getCachedToken(): string {
  if (typeof window === 'undefined') return '';
  return sessionStorage.getItem('vinxa_token') || '';
}

export function setCachedToken(token: string): void {
  if (typeof window !== 'undefined') {
    sessionStorage.setItem('vinxa_token', token);
  }
}

export function clearCachedToken(): void {
  if (typeof window !== 'undefined') {
    sessionStorage.removeItem('vinxa_token');
  }
}

/**
 * Checks whether a signed token is missing, malformed, or within `skewMs` of expiring.
 */
export function isTokenExpiringSoon(token: string | null | undefined, skewMs = 15_000): boolean {
  if (!token) return true;
  const parts = token.split('.');
  if (parts.length !== 2) return true;
  try {
    const base64 = parts[0].replace(/-/g, '+').replace(/_/g, '/');
    const json = atob(base64);
    const payload = JSON.parse(json) as { exp?: number };
    if (typeof payload.exp !== 'number') return true;
    return Date.now() + skewMs >= payload.exp;
  } catch {
    return true;
  }
}

/**
 * Exchanges workspace passcode for a signed short-lived authentication token.
 * Skips expired/expiring cached tokens or forces a fresh login when `forceRefresh` is true.
 */
export async function loginAndGetToken(passcode: string, forceRefresh = false): Promise<string> {
  if (!passcode) return '';
  if (!forceRefresh) {
    const cached = getCachedToken();
    if (cached && !isTokenExpiringSoon(cached)) return cached;
  }
  clearCachedToken();

  try {
    const res = await fetch(`${API_BASE}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ passcode }),
      credentials: 'include',
    });
    if (res.ok) {
      const data = await res.json();
      if (data.token) {
        setCachedToken(data.token);
        return data.token;
      }
    }
  } catch (err) {
    console.error('[Auth] Failed to exchange passcode for token:', err);
  }
  return '';
}

export async function fetchWithAuth(url: string, options: RequestInit = {}): Promise<Response> {
  const passcode = getPasscode();
  let token = getCachedToken();

  // Proactively refresh if missing or about to expire
  if ((!token || isTokenExpiringSoon(token)) && passcode) {
    token = await loginAndGetToken(passcode, true);
  }

  const buildHeaders = (authVal: string) => {
    const headers = new Headers(options.headers || {});
    if (authVal) {
      headers.set('Authorization', `Bearer ${authVal}`);
    }
    return headers;
  };

  let res = await fetch(url, {
    ...options,
    headers: buildHeaders(token || passcode),
    credentials: 'include',
  });

  // If server rejected an expired/revoked token, re-login once with passcode and retry
  if (res.status === 401 && passcode) {
    const refreshed = await loginAndGetToken(passcode, true);
    if (refreshed) {
      res = await fetch(url, {
        ...options,
        headers: buildHeaders(refreshed),
        credentials: 'include',
      });
    }
  }

  return res;
}
