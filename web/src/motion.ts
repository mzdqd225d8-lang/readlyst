import { useCallback, useLayoutEffect, useRef, type MouseEvent } from 'react';
import { useLocation, useNavigate } from 'react-router';

const still = () => matchMedia('(prefers-reduced-motion: reduce)').matches;

/** Lets a cover's colour into the light behind the page. It stays until the next one. */
export function tint(color: string | null): void {
  if (color) document.querySelector<HTMLElement>('.ambient')?.style.setProperty('--light', color);
}

/**
 * Follows links inside Readlyst with the browser's own page transition. Changes within a page, such as filters,
 * stay instant, and so does everything in browsers without it or for readers who prefer less movement.
 */
export function useGlide() {
  const go = useNavigate();
  const { key, pathname } = useLocation();
  const arrived = useRef<(() => void) | null>(null);
  useLayoutEffect(() => { arrived.current?.(); arrived.current = null; }, [key]);
  return useCallback((e: MouseEvent) => {
    if (!('startViewTransition' in document) || still() || e.button || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
    const link = (e.target as Element).closest<HTMLAnchorElement>('a[href^="/"]');
    if (!link || link.target || link.dataset.instant !== undefined || link.pathname === pathname) return;
    e.preventDefault();
    // Handlers on the link itself run after this one, and may still name what should move along.
    queueMicrotask(() => setTimeout(() => {
      document.startViewTransition(() => new Promise<void>((done) => {
        arrived.current = done;
        setTimeout(done, 500);
        void go(link.pathname + link.search + link.hash);
      }));
    }));
  }, [go, pathname]);
}
