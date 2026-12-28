import { useEffect, useState } from 'react';

/**
 * "Add to home screen". Android and desktop Chrome hand us an install prompt to show on a tap;
 * iPhone Safari has none, so there we explain the Share menu instead.
 */
let deferred: any = null;
const listeners = new Set<() => void>();
if (typeof window !== 'undefined') {
  window.addEventListener('beforeinstallprompt', (e) => { e.preventDefault(); deferred = e; listeners.forEach((f) => f()); });
  window.addEventListener('appinstalled', () => { deferred = null; listeners.forEach((f) => f()); });
}

export function registerServiceWorker() {
  if (!('serviceWorker' in navigator) || window.top !== window.self) return;
  if (location.protocol !== 'https:' && location.hostname !== 'localhost') return;
  window.addEventListener('load', () => { navigator.serviceWorker.register('/sw.js').catch(() => undefined); });
}

export const isStandalone = () => window.matchMedia?.('(display-mode: standalone)').matches || (navigator as any).standalone === true;
export const isIos = () => /iphone|ipad|ipod/i.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);

export function useInstall() {
  const [, force] = useState(0);
  useEffect(() => { const f = () => force((x) => x + 1); listeners.add(f); return () => { listeners.delete(f); }; }, []);
  const standalone = isStandalone();
  const canPrompt = !!deferred && !standalone;
  const iosHint = !standalone && !deferred && isIos();
  return {
    available: canPrompt || iosHint,
    ios: iosHint,
    async prompt(): Promise<boolean> {
      if (!deferred) return false;
      const e = deferred; deferred = null; force((x) => x + 1);
      e.prompt();
      const choice = await e.userChoice.catch(() => null);
      return choice?.outcome === 'accepted';
    },
  };
}
