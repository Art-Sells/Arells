'use client';

import { useEffect } from 'react';

/** Only a reload's first page needs this; later links and Back already land in the right place. */
let handled = false;

/** Starts a reloaded page at the top, where the browser would return to the old scroll position. */
export default function TopOnReload() {
  useEffect(() => {
    if (handled) return;
    handled = true;
    const [navigation] = performance.getEntriesByType('navigation') as PerformanceNavigationTiming[];
    if (navigation?.type !== 'reload') return;

    const previous = window.history.scrollRestoration;
    window.history.scrollRestoration = 'manual';
    window.scrollTo(0, 0);
    window.requestAnimationFrame(() => window.scrollTo(0, 0));

    // The browser can restore the position until loading ends. Then give control back so Back keeps your place.
    const release = () => window.setTimeout(() => { window.history.scrollRestoration = previous; }, 100);
    if (document.readyState === 'complete') release();
    else window.addEventListener('load', release, { once: true });
  }, []);

  return null;
}
