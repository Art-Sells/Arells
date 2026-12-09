'use client';

import { useEffect, useRef } from 'react';

const MS_PER_PIXEL = 80;

/** Once a visitor takes control, use native scrolling for the rest of the visit. */
export function useFeedAutoScroll(enabled: boolean, hasPosts: boolean) {
  const viewportRef = useRef<HTMLDivElement>(null);
  const postsRef = useRef<HTMLOListElement>(null);
  const manual = useRef(false);
  const stop = useRef<(() => void) | null>(null);

  useEffect(() => {
    const viewport = viewportRef.current;
    const posts = postsRef.current;
    if (!enabled || !hasPosts || !viewport || !posts || !posts.animate || typeof ResizeObserver === 'undefined') return;

    const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)');
    let motion: Animation | null = null;
    let distance = 0;
    const settle = () => {
      if (!motion) return;
      const progress = motion.effect?.getComputedTiming().progress ?? 0;
      motion.cancel();
      motion = null;
      viewport.scrollTop += distance * progress;
    };
    const update = () => {
      settle();
      if (manual.current || reducedMotion.matches || document.hidden) return;
      distance = viewport.scrollHeight - viewport.clientHeight - viewport.scrollTop;
      if (distance <= 0) return;
      motion = posts.animate(
        [{ transform: 'translate3d(0, 0, 0)' }, { transform: `translate3d(0, ${-distance}px, 0)` }],
        { duration: distance * MS_PER_PIXEL, easing: 'linear', fill: 'forwards' },
      );
      motion.onfinish = settle;
    };

    const observer = new ResizeObserver(update);
    observer.observe(viewport);
    observer.observe(posts);
    reducedMotion.addEventListener('change', update);
    document.addEventListener('visibilitychange', update);
    stop.current = settle;
    return () => {
      observer.disconnect();
      reducedMotion.removeEventListener('change', update);
      document.removeEventListener('visibilitychange', update);
      settle();
      stop.current = null;
    };
  }, [enabled, hasPosts]);

  function takeControl() {
    manual.current = true;
    stop.current?.();
  }

  return { viewportRef, postsRef, takeControl };
}
