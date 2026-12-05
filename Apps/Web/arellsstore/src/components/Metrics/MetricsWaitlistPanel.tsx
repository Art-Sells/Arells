'use client';

import { useEffect, useId, useState } from 'react';

type WaitlistResult =
  | { status: 'loading' }
  | { status: 'loaded'; count: number }
  | { status: 'error'; message: string };

function getMetricsKey(): string | null {
  try {
    return window.sessionStorage.getItem('metrics_api_key');
  } catch {
    return null;
  }
}

export default function MetricsWaitlistPanel() {
  const [open, setOpen] = useState(false);
  const [result, setResult] = useState<WaitlistResult>({ status: 'loading' });
  const panelId = useId();

  useEffect(() => {
    if (!open) return;

    const controller = new AbortController();
    const key = getMetricsKey();
    const load = async () => {
      try {
        const response = await fetch('/api/metrics/waitlist', {
          cache: 'no-store',
          signal: controller.signal,
          headers: key ? { Authorization: `Bearer ${key}` } : undefined,
        });
        if (controller.signal.aborted) return;
        if (response.status === 401) {
          setResult({ status: 'error', message: 'Metrics API key required.' });
          return;
        }
        if (!response.ok) throw new Error('Waitlist request failed');

        const { count } = (await response.json()) as { count?: unknown };
        if (typeof count !== 'number' || !Number.isSafeInteger(count) || count < 0) {
          throw new Error('Invalid waitlist count');
        }
        if (!controller.signal.aborted) setResult({ status: 'loaded', count });
      } catch {
        if (!controller.signal.aborted) {
          setResult({ status: 'error', message: 'Couldn’t load the waitlist count. Close and reopen to retry.' });
        }
      }
    };

    void load();
    return () => controller.abort();
  }, [open]);

  return (
    <div className="metrics-waitlist">
      <button
        type="button"
        className={`metrics-toggle-btn${open ? ' is-active' : ''}`}
        aria-expanded={open}
        aria-controls={panelId}
        onClick={() => {
          if (!open) setResult({ status: 'loading' });
          setOpen(!open);
        }}
      >
        Waitlist
      </button>
      <div id={panelId} className="metrics-waitlist-panel metrics-kpi-card myinv-accent-border" hidden={!open}>
        <div role="status">
          <div className="metrics-kpi-label metrics-growth-toolbar-tone">Total waitlist signups</div>
          {result.status === 'loading' && <div className="metrics-kpi-sublabel">Loading waitlist…</div>}
          {result.status === 'loaded' && <div className="metrics-kpi-value">{result.count.toLocaleString()}</div>}
          {result.status === 'error' && <p className="metrics-error">{result.message}</p>}
        </div>
      </div>
    </div>
  );
}
