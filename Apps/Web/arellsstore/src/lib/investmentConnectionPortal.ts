/** postMessage source for the SnapTrade portal return popup. */
export const INVESTMENT_CONNECTION_MESSAGE = 'arells-investment-connection';

/** Fired after a successful Settings (or off-Home) portal connect so the Account Connected modal can open. */
export const INVESTMENT_CONNECTED_EVENT = 'arells:investment-connected';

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
 * Opens the SnapTrade portal in a popup so the current page is not navigated away.
 * Falls back to a full-page assign if the popup is blocked.
 */
export function openInvestmentConnectionPortal(url: string): Promise<InvestmentPortalResult> {
  const popup = window.open(url, 'arells-investment-connection', 'popup=yes,width=520,height=780');
  if (!popup) {
    window.location.assign(url);
    return new Promise(() => {});
  }

  return new Promise((resolve) => {
    let settled = false;
    const finish = (result: InvestmentPortalResult) => {
      if (settled) return;
      settled = true;
      window.removeEventListener('message', onMessage);
      window.clearInterval(timer);
      resolve(result);
      try {
        if (!popup.closed) popup.close();
      } catch {
        // Popup may already be gone.
      }
    };

    const onMessage = (event: MessageEvent) => {
      if (event.origin !== window.location.origin) return;
      const data = event.data;
      if (!data || typeof data !== 'object' || data.source !== INVESTMENT_CONNECTION_MESSAGE) return;
      finish(isPortalResult(data.result) ? data.result : 'closed');
    };

    // Wait briefly after close so a same-tick postMessage from the return page can win.
    const timer = window.setInterval(() => {
      if (!popup.closed) return;
      window.clearInterval(timer);
      window.setTimeout(() => finish('closed'), 400);
    }, 400);

    window.addEventListener('message', onMessage);
  });
}
