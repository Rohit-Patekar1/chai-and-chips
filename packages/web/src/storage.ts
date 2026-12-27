/** localStorage that never throws (some embedded or private browsers block it); falls back to memory. */
const mem = new Map<string, string>();
function real(): Storage | null { try { const s = window.localStorage; s.getItem('x'); return s; } catch { return null; } }
const s = real();
export const ls = {
  getItem(k: string): string | null { try { return s ? s.getItem(k) : mem.get(k) ?? null; } catch { return mem.get(k) ?? null; } },
  setItem(k: string, v: string) { mem.set(k, v); try { s?.setItem(k, v); } catch { /* memory only */ } },
  removeItem(k: string) { mem.delete(k); try { s?.removeItem(k); } catch { /* memory only */ } },
};
