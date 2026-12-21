/** postMessage source for the SnapTrade portal return popup. */
export const INVESTMENT_CONNECTION_MESSAGE = 'arells-investment-connection';

/** Fired after a successful Settings (or off-Home) portal connect so the Account Connected modal can open. */
export const INVESTMENT_CONNECTED_EVENT = 'arells:investment-connected';

const POPUP_FEATURES = 'popup=yes,width=520,height=780';
const POPUP_NAME = 'arells-investment-connection';

export function announceInvestmentConnected() {
  window.dispatchEvent(new Event(INVESTMENT_CONNECTED_EVENT));
}

export type InvestmentPortalResult =
  | 'connected'
  | 'pending'
  | 'abandoned'
  | 'expired'
  | 'error'
  | 'busy'
  | 'signin'
  | 'closed';

function isPortalResult(value: unknown): value is Exclude<InvestmentPortalResult, 'closed'> {
  return value === 'connected' || value === 'pending' || value === 'abandoned' || value === 'expired'
    || value === 'error' || value === 'busy' || value === 'signin';
}

/**
 * Persistent listener for callback results from the OAuth popup via BroadcastChannel and postMessage.
 * Survives Cross-Origin-Opener-Policy severing `popup.closed` while the user is still inside SnapTrade.
 */
export function subscribeInvestmentPortalResult(
  onResult: (result: Exclude<InvestmentPortalResult, 'closed'>) => void,
): () => void {
  let channel: BroadcastChannel | null = null;
  const handlePayload = (data: unknown) => {
    if (!data || typeof data !== 'object') return;
    const payload = data as { source?: unknown; result?: unknown };
    if (payload.source !== INVESTMENT_CONNECTION_MESSAGE) return;
    if (isPortalResult(payload.result)) onResult(payload.result);
  };
  const onMessage = (event: MessageEvent) => {
    if (event.origin !== window.location.origin) return;
    handlePayload(event.data);
  };
  try {
    if (typeof BroadcastChannel === 'function') {
      channel = new BroadcastChannel(INVESTMENT_CONNECTION_MESSAGE);
      channel.onmessage = (event) => handlePayload(event.data);
    }
  } catch {
    channel = null;
  }
  window.addEventListener('message', onMessage);
  return () => {
    window.removeEventListener('message', onMessage);
    try { channel?.close(); } catch { /* ignore */ }
  };
}

/**
 * Open the portal popup during the click gesture (before any await).
 * Callers that fetch a URL first must use this so the popup isn’t blocked.
 */
export function openInvestmentConnectionPopupShell(): Window | null {
  return window.open('about:blank', POPUP_NAME, POPUP_FEATURES);
}

/**
 * Opens the SnapTrade portal in a popup so the current page is not navigated away.
 * Pass a shell from `openInvestmentConnectionPopupShell` when the URL is fetched after click.
 * Falls back to a full-page assign if the popup is blocked and no shell was provided.
 */
export function openInvestmentConnectionPortal(
  url: string,
  shell?: Window | null,
): Promise<InvestmentPortalResult> {
  let popup: Window | null = null;
  if (shell && !shell.closed) {
    try {
      shell.location.href = url;
      popup = shell;
    } catch {
      popup = null;
    }
  }
  if (!popup) popup = window.open(url, POPUP_NAME, POPUP_FEATURES);
  if (!popup) {
    window.location.assign(url);
    return new Promise(() => {});
  }

  return new Promise((resolve) => {
    let settled = false;
    let channel: BroadcastChannel | null = null;
    const finish = (result: InvestmentPortalResult) => {
      if (settled) return;
      settled = true;
      window.removeEventListener('message', onMessage);
      window.clearInterval(timer);
      try { channel?.close(); } catch { /* ignore */ }
      resolve(result);
      try {
        if (!popup.closed) popup.close();
      } catch {
        // Popup may already be gone.
      }
    };

    const handlePayload = (data: unknown) => {
      if (!data || typeof data !== 'object') return;
      const payload = data as { source?: unknown; result?: unknown };
      if (payload.source !== INVESTMENT_CONNECTION_MESSAGE) return;
      finish(isPortalResult(payload.result) ? payload.result : 'closed');
    };

    const onMessage = (event: MessageEvent) => {
      if (event.origin !== window.location.origin) return;
      handlePayload(event.data);
    };

    try {
      if (typeof BroadcastChannel === 'function') {
        channel = new BroadcastChannel(INVESTMENT_CONNECTION_MESSAGE);
        channel.onmessage = (event) => handlePayload(event.data);
      }
    } catch {
      channel = null;
    }

    // Wait briefly after close so a same-tick postMessage from the return page can win.
    const timer = window.setInterval(() => {
      if (!popup.closed) return;
      window.clearInterval(timer);
      window.setTimeout(() => finish('closed'), 400);
    }, 400);

    window.addEventListener('message', onMessage);
  });
}

export type SyncedConnectionsPayload = {
  status?: string;
  configured?: boolean;
  connections?: Array<{ id?: string; name?: string; status?: string }>;
};

function hasPendingConnection(payload: SyncedConnectionsPayload | null): boolean {
  const rows = Array.isArray(payload?.connections) ? payload.connections : [];
  if (!rows.length) return true;
  return rows.some((row) => row?.status === 'pending');
}

const POST_CONNECT_SYNC_DELAYS_MS = [1_500, 2_500, 3_500, 4_500, 5_000];

/**
 * Right after a brokerage OAuth connection completes, SnapTrade imports accounts and holdings
 * asynchronously (typically 3–15s). Poll POST /api/investment-connections { action: 'sync' }
 * until no connection is still `pending` so positions and profile returns are immediately ready.
 */
export async function syncConnectedInvestments(): Promise<SyncedConnectionsPayload | null> {
  let latest: SyncedConnectionsPayload | null = null;
  for (let attempt = 0; attempt <= POST_CONNECT_SYNC_DELAYS_MS.length; attempt++) {
    try {
      const response = await fetch('/api/investment-connections', {
        method: 'POST',
        credentials: 'same-origin',
        cache: 'no-store',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'sync' }),
      });
      if (response.ok) {
        latest = await response.json() as SyncedConnectionsPayload;
        if (!hasPendingConnection(latest)) return latest;
      }
    } catch {
      // Retry while SnapTrade finishes its initial brokerage import.
    }
    const delay = POST_CONNECT_SYNC_DELAYS_MS[attempt];
    if (delay === undefined) break;
    await new Promise((resolve) => setTimeout(resolve, delay));
  }
  return latest;
}
