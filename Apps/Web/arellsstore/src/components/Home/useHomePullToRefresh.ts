'use client';

import { useEffect, useState } from 'react';

const EDGE_PX = 1;
const PULL_PX = 80;
const WHEEL_PX = 100;
const WHEEL_PAUSE_MS = 250;
const MAX_VISUAL_PULL_PX = 76;
const REFRESH_HOLD_PX = 60;
const RELOAD_DELAY_MS = 380;
const NO_REFRESH = 'input, textarea, select, [contenteditable]:not([contenteditable="false"]), dialog, [role="dialog"]';

export interface HomePullToRefreshState {
  pullOffset: number;
  refreshing: boolean;
}

export function useHomePullToRefresh(): HomePullToRefreshState {
  const [state, setState] = useState<HomePullToRefreshState>({ pullOffset: 0, refreshing: false });

  useEffect(() => {
    let reloading = false;
    let start: { id: number; x: number; y: number } | undefined;
    let lastWheel = -Infinity;
    let wheelPull = 0;
    let wheelArmed = false;
    let wheelResetTimer: ReturnType<typeof setTimeout> | undefined;
    let reloadTimer: ReturnType<typeof setTimeout> | undefined;

    const clearWheelReset = () => {
      if (wheelResetTimer !== undefined) {
        clearTimeout(wheelResetTimer);
        wheelResetTimer = undefined;
      }
    };

    const setPull = (pullOffset: number) => {
      if (reloading) return;
      const clamped = Math.max(0, Math.min(MAX_VISUAL_PULL_PX, Math.round(pullOffset)));
      setState((prev) => (prev.pullOffset === clamped && !prev.refreshing ? prev : { pullOffset: clamped, refreshing: false }));
    };

    const atTop = () => window.scrollY <= EDGE_PX && (document.scrollingElement?.scrollTop ?? 0) <= EDGE_PX;
    const canPull = (target: EventTarget | null) => {
      if (!atTop() || document.activeElement?.matches(NO_REFRESH)) return false;
      if (!(target instanceof Element)) return true;
      if (target.closest(NO_REFRESH)) return false;
      // Let an embedded feed or any nested scroller return to its own top first.
      for (let element: Element | null = target; element; element = element.parentElement) {
        if (element.scrollTop > EDGE_PX) return false;
      }
      return true;
    };
    const reload = () => {
      if (reloading) return;
      reloading = true;
      clearWheelReset();
      setState({ pullOffset: REFRESH_HOLD_PX, refreshing: true });
      reloadTimer = setTimeout(() => {
        window.location.reload();
      }, RELOAD_DELAY_MS);
    };
    const touchStart = (event: TouchEvent) => {
      start = undefined;
      if (event.touches.length !== 1 || !canPull(event.target)) return;
      const { identifier: id, clientX: x, clientY: y } = event.touches[0];
      start = { id, x, y };
    };
    const touchMove = (event: TouchEvent) => {
      if (!start) return;
      const touch = event.touches[0];
      if (event.touches.length !== 1 || touch.identifier !== start.id || !atTop()) {
        start = undefined;
        setPull(0);
        return;
      }
      const down = touch.clientY - start.y;
      const sideways = Math.abs(touch.clientX - start.x);
      if (down < -8 || (sideways > 12 && sideways >= down)) {
        start = undefined;
        setPull(0);
        return;
      }
      if (down > 8 && down > sideways) {
        if (event.cancelable) event.preventDefault();
        setPull(down * 0.65);
      }
    };
    const touchEnd = (event: TouchEvent) => {
      const origin = start;
      start = undefined;
      if (!origin || event.touches.length || !atTop()) {
        setPull(0);
        return;
      }
      const touch = event.changedTouches[0];
      if (!touch || touch.identifier !== origin.id) {
        setPull(0);
        return;
      }
      const down = touch.clientY - origin.y;
      if (down >= PULL_PX && down > Math.abs(touch.clientX - origin.x)) {
        reload();
      } else {
        setPull(0);
      }
    };
    const touchCancel = () => {
      start = undefined;
      setPull(0);
    };
    const wheel = (event: WheelEvent) => {
      const upward = event.deltaY < 0 && Math.abs(event.deltaY) > Math.abs(event.deltaX) &&
        !event.ctrlKey && !event.metaKey && !event.shiftKey;
      if (event.timeStamp - lastWheel > WHEEL_PAUSE_MS) {
        wheelArmed = upward && canPull(event.target);
        wheelPull = 0;
      }
      lastWheel = event.timeStamp;
      if (!upward || !canPull(event.target)) {
        wheelArmed = false;
        clearWheelReset();
        setPull(0);
      }
      if (!wheelArmed) return;
      const scale = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? window.innerHeight : 1;
      wheelPull -= event.deltaY * scale;
      if (wheelPull >= WHEEL_PX) {
        reload();
        return;
      }
      setPull((wheelPull / WHEEL_PX) * REFRESH_HOLD_PX);
      clearWheelReset();
      wheelResetTimer = setTimeout(() => {
        wheelPull = 0;
        wheelArmed = false;
        setPull(0);
      }, WHEEL_PAUSE_MS + 60);
    };

    window.addEventListener('touchstart', touchStart, { passive: true });
    window.addEventListener('touchmove', touchMove, { passive: false });
    window.addEventListener('touchend', touchEnd, { passive: true });
    window.addEventListener('touchcancel', touchCancel, { passive: true });
    window.addEventListener('wheel', wheel, { passive: true });
    return () => {
      clearWheelReset();
      if (reloadTimer !== undefined) clearTimeout(reloadTimer);
      window.removeEventListener('touchstart', touchStart);
      window.removeEventListener('touchmove', touchMove);
      window.removeEventListener('touchend', touchEnd);
      window.removeEventListener('touchcancel', touchCancel);
      window.removeEventListener('wheel', wheel);
    };
  }, []);

  return state;
}
