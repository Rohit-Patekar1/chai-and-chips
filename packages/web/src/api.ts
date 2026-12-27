import { ls } from './storage';
import type { User } from './types';

/** Where the game server lives. Same origin by default; a static copy of the app can point elsewhere. */
export const SERVER_URL: string = (window as any).CC_SERVER_URL || import.meta.env.VITE_SERVER_URL || '';

const TOKEN_KEY = 'cc.token';
const USER_KEY = 'cc.user';
export const session = {
  get token() { return ls.getItem(TOKEN_KEY); },
  get user(): User | null { try { return JSON.parse(ls.getItem(USER_KEY) || 'null'); } catch { return null; } },
  save(token: string, user: User) { ls.setItem(TOKEN_KEY, token); ls.setItem(USER_KEY, JSON.stringify(user)); },
  clear() { ls.removeItem(TOKEN_KEY); ls.removeItem(USER_KEY); },
};

export async function api<T = any>(path: string, body?: unknown): Promise<T> {
  const token = session.token;
  let r: Response;
  try {
    r = await fetch(`${SERVER_URL}/api/${path}`, {
      method: body !== undefined ? 'POST' : 'GET',
      headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) },
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
  } catch {
    throw new Error('Can’t reach the game server');
  }
  const j = await r.json().catch(() => ({}));
  if (r.status === 401 && path !== 'auth/login') session.clear();
  if (!r.ok) throw new Error(Array.isArray(j.message) ? j.message[0] : j.message || 'Something went wrong');
  return j as T;
}

export async function serverOnline(): Promise<boolean> {
  try {
    const r = await fetch(`${SERVER_URL}/api/health`, { signal: AbortSignal.timeout(4000) });
    return r.ok;
  } catch { return false; }
}
