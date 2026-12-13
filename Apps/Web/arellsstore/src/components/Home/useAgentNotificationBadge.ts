import { useCallback, useEffect, useRef, useState } from 'react';

const REFRESH_MS = 30_000;
const ENDPOINT = '/api/agent-notifications';

export function useAgentNotificationBadge(inboxOpen: boolean, enabled = true) {
  const [unreadCount, setUnreadCount] = useState(0);
  const pending = useRef(0);
  const saving = useRef<Promise<void> | null>(null);

  const saveSeen = useCallback(() => {
    if (saving.current) return saving.current;
    if (!pending.current) return;
    const request = (async () => {
      while (pending.current) {
        const viewedThrough = pending.current;
        const response = await fetch(ENDPOINT, {
          method: 'PATCH',
          credentials: 'same-origin',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ viewedThrough }),
          keepalive: true,
        });
        if (!response.ok) return;
        if (pending.current === viewedThrough) pending.current = 0;
      }
    })().catch(() => {
      // Retry the pending marker on the next badge refresh.
    }).finally(() => { saving.current = null; });
    saving.current = request;
    return request;
  }, []);

  const onInboxViewed = useCallback((viewedThrough: number) => {
    pending.current = Math.max(pending.current, viewedThrough);
    setUnreadCount(0);
    void saveSeen();
  }, [saveSeen]);

  useEffect(() => {
    if (!enabled || inboxOpen) return;
    if (process.env.NODE_ENV === 'development') {
      // Preview only the badge on the existing Home page; no demo inbox records are created.
      const sample = new URLSearchParams(window.location.search).get('previewNotifications');
      if (sample && /^\d+$/.test(sample) && Number.isSafeInteger(Number(sample))) {
        setUnreadCount(Number(sample));
        return;
      }
    }
    const controller = new AbortController();
    let checking = false;
    const refresh = async () => {
      if (checking || document.visibilityState !== 'visible') return;
      checking = true;
      try {
        await saveSeen();
        if (controller.signal.aborted) return;
        const response = await fetch(`${ENDPOINT}?unread=1`, {
          signal: controller.signal, cache: 'no-store', credentials: 'same-origin',
        });
        if (!response.ok) return;
        const { unreadCount: count } = await response.json();
        if (!controller.signal.aborted && Number.isSafeInteger(count) && count >= 0) setUnreadCount(count);
      } catch {
        // A failed check is not evidence that the inbox is empty.
      } finally {
        checking = false;
      }
    };
    void refresh();
    const timer = window.setInterval(refresh, REFRESH_MS);
    document.addEventListener('visibilitychange', refresh);
    return () => {
      controller.abort();
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', refresh);
    };
  }, [enabled, inboxOpen, saveSeen]);

  return { unreadCount, onInboxViewed };
}
