import { useSyncExternalStore } from 'react';

export type Theme = 'light' | 'dark' | 'device';
const KEY = 'readlyst-theme';
const bright = matchMedia('(prefers-color-scheme: light)');
const listeners = new Set<() => void>();
const isTheme = (v: unknown): v is Theme => v === 'light' || v === 'dark' || v === 'device';

/** What this browser chose. Each phone and computer keeps its own. */
function saved(): Theme {
  try { const v = localStorage.getItem(KEY); return isTheme(v) ? v : 'dark'; } catch { return 'dark'; }
}
let theme = saved();

/** index.html does the same before the first paint, so keep the two alike. */
function show(): void {
  const look = theme === 'device' ? (bright.matches ? 'light' : 'dark') : theme;
  const root = document.documentElement;
  root.dataset.theme = look;
  // The colour of the phone's status bar.
  document.querySelector('meta[name=theme-color]')?.setAttribute('content', getComputedStyle(root).getPropertyValue('--ink').trim());
}

export function setTheme(next: Theme): void {
  theme = next;
  try { localStorage.setItem(KEY, next); } catch { /* Private windows may refuse. It then lasts until the page closes. */ }
  show();
  listeners.forEach((tell) => tell());
}

export const useTheme = () => useSyncExternalStore((tell) => { listeners.add(tell); return () => listeners.delete(tell); }, () => theme);

bright.addEventListener('change', show);
// Another tab changed it.
addEventListener('storage', (e) => { if (e.key === KEY) { theme = saved(); show(); listeners.forEach((tell) => tell()); } });
show();
