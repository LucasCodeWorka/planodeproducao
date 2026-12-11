const TOKEN_KEY = 'pp_admin_token';
/** Login pelo Liebe Hub: quem confere é o servidor (middleware.ts); as telas não pedem senha. */
export const COM_HUB = process.env.NEXT_PUBLIC_LIEBE_HUB === '1';

export function getToken(): string | null {
  if (typeof window === 'undefined') return null;
  if (COM_HUB) return 'hub';
  return localStorage.getItem(TOKEN_KEY);
}

export function setToken(token: string): void {
  const clean = String(token || '')
    .trim()
    .replace(/[\u0000-\u001F\u007F]/g, '');
  localStorage.setItem(TOKEN_KEY, clean);
}

export function clearToken(): void {
  localStorage.removeItem(TOKEN_KEY);
}

export function authHeaders(): HeadersInit {
  const token = String(getToken() || '')
    .trim()
    .replace(/[\u0000-\u001F\u007F]/g, '');
  return token ? { Authorization: `Bearer ${token}` } : {};
}
