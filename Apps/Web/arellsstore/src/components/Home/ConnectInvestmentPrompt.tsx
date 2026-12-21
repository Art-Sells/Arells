'use client';

import { usePathname, useRouter } from 'next/navigation';
import { useEffect, useRef, useState } from 'react';
import { useUser } from '../../context/UserContext';
import { useGuestPreview } from '../../hooks/useGuestPreview';
import {
  INVESTMENT_CONNECTED_EVENT,
  openInvestmentConnectionPopupShell,
  openInvestmentConnectionPortal,
  subscribeInvestmentPortalResult,
  syncConnectedInvestments,
  type InvestmentPortalResult,
} from '../../lib/investmentConnectionPortal';
import styles from './ConnectInvestmentPrompt.module.css';

// Older builds deferred the prompt for the whole tab; clear that so it shows again.
const LEGACY_DISMISSED_KEY = 'arells:investment-connection-deferred';
/** Signed-in Home fires this once the page has opened, so the prompt never covers sign-in. */
const HOME_OPENED_EVENT = 'arells:home-opened';
/** Own profile page fires this on mount so the prompt shows every time My Account loads. */
const OWN_PROFILE_OPENED_EVENT = 'arells:own-profile-opened';
/** Routes where the connect prompt never shows (Vavity pages and sign-in/sign-up flows). */
const EXCLUDED_PROMPT_PATHS = ['/vavity', '/signin', '/signup', '/forgot-password'];

function isExcludedPromptPath(pathname: string | null): boolean {
  if (!pathname) return false;
  return EXCLUDED_PROMPT_PATHS.some((base) => pathname === base || pathname.startsWith(`${base}/`));
}

type ConnectionStatus = 'disconnected' | 'pending' | 'connected' | 'error';
type PromptView = 'connect' | 'syncing' | 'connected';

function readConnectionReturn(): string | null {
  if (typeof window === 'undefined') return null;
  try {
    return new URL(window.location.href).searchParams.get('investmentConnection');
  } catch {
    return null;
  }
}

function clearConnectionReturnQuery() {
  if (typeof window === 'undefined') return;
  try {
    const url = new URL(window.location.href);
    if (!url.searchParams.has('investmentConnection')) return;
    url.searchParams.delete('investmentConnection');
    const clean = `${url.pathname}${url.search}${url.hash}`;
    window.history.replaceState(null, '', clean);
  } catch {
    // History API may be unavailable in restricted contexts.
  }
}

function connectionError() {
  return 'Connection error';
}

function parseConnectionPayload(data: {
  status?: string;
  configured?: boolean;
  connections?: unknown;
}): { status: ConnectionStatus; configured: boolean; institution: string } | null {
  if (typeof data.configured !== 'boolean' ||
    !['disconnected', 'pending', 'connected', 'error'].includes(data.status ?? '')) {
    return null;
  }
  const rows = Array.isArray(data.connections) ? data.connections : [];
  const named = [...rows].reverse().find((row) => (
    row && typeof row === 'object' && typeof (row as { name?: string }).name === 'string'
    && (row as { name: string }).name.trim()
    && ['connected', 'pending', 'stale'].includes((row as { status?: string }).status ?? '')
  )) as { name: string } | undefined;
  return {
    status: data.status as ConnectionStatus,
    configured: data.configured,
    institution: named?.name.trim() || 'Investment',
  };
}

function ConnectInvestmentDialog({
  view,
  institution,
  configured,
  onDismiss,
  onConnectAnother,
  onPortalResult,
}: {
  view: PromptView;
  institution: string;
  configured: boolean;
  onDismiss: () => void;
  onConnectAnother: () => void;
  onPortalResult: (result: InvestmentPortalResult) => void | Promise<void>;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [connecting, setConnecting] = useState<false | 'opening' | 'syncing'>(false);
  const [error, setError] = useState('');
  const [message, setMessage] = useState('');
  const [messageOpen, setMessageOpen] = useState(false);
  const titleId = view === 'connected'
    ? 'investment-connected-title'
    : view === 'syncing'
      ? 'investment-syncing-title'
      : 'investment-connection-title';

  useEffect(() => {
    const node = dialog.current;
    if (node && !node.open) {
      node.showModal();
      // Focus the dialog shell, not the CTA — otherwise the open focus ring looks like a double border.
      node.focus();
    }
    return () => {
      if (node?.open) node.close();
    };
  }, []);

  // Collapse to 0 when empty; expand + fade only while a message is showing.
  useEffect(() => {
    if (error) {
      setMessage(error);
      setMessageOpen(false);
      const show = window.setTimeout(() => setMessageOpen(true), 48);
      return () => window.clearTimeout(show);
    }
    setMessageOpen(false);
    const clear = window.setTimeout(() => setMessage(''), 500);
    return () => window.clearTimeout(clear);
  }, [error]);

  function dismiss() {
    const node = dialog.current;
    if (view === 'syncing' || connecting || !node?.open || node.dataset.closing !== undefined) return;
    // Reduced motion turns the fade off, so no animationend would ever finish dismiss.
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
      node.close();
      onDismiss();
      return;
    }
    node.dataset.closing = '';
  }

  async function connect() {
    if (connecting) return;
    if (view === 'connected') {
      onConnectAnother();
      return;
    }
    setConnecting('opening');
    setError('');
    if (!configured) {
      setError('Connection error');
      setConnecting(false);
      return;
    }
    // Open popup shell synchronously on click so browsers don't block it after the await.
    const shell = openInvestmentConnectionPopupShell();
    try {
      const response = await fetch('/api/investment-connections', {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'start' }),
      });
      const data = await response.json();
      if (!response.ok || typeof data.url !== 'string') {
        throw new Error(connectionError());
      }
      const url = new URL(data.url);
      if (url.protocol !== 'https:') throw new Error(connectionError());
      const result = await openInvestmentConnectionPortal(url.href, shell);
      if (result === 'connected' || result === 'pending') setConnecting('syncing');
      await onPortalResult(result);
    } catch {
      try { shell?.close(); } catch { /* already gone */ }
      setError(connectionError());
    } finally {
      setConnecting(false);
    }
  }

  return (
    <dialog
      ref={dialog}
      className={styles.dialog}
      tabIndex={-1}
      aria-labelledby={titleId}
      onCancel={(event) => {
        event.preventDefault();
        dismiss();
      }}
      onAnimationEnd={(event) => {
        if (event.target !== event.currentTarget || event.currentTarget.dataset.closing === undefined) return;
        event.currentTarget.close();
        onDismiss();
      }}
      onClose={(event) => { delete event.currentTarget.dataset.closing; }}
    >
      <div className={`${styles.dialogContent}${view === 'syncing' ? ` ${styles.syncingContent}` : ''}`}>
        {view === 'syncing' ? (
          <div className={styles.syncingSection}>
            <div className={styles.syncingLoader} role="status" aria-label="Syncing investments">
              <span className={styles.syncingLoaderRing} aria-hidden="true" />
            </div>
            <p id={titleId} className={styles.intro}>
              Syncing investments<br />
              Please wait
            </p>
            <p className={`${styles.subcopy} ${styles.syncingSubcopy}`}>Do not reload page</p>
          </div>
        ) : (
          <>
            {view === 'connected' ? (
              <p id={titleId} className={`${styles.intro} ${styles.connectedTitle}`}>
                {institution} Account Connected
              </p>
            ) : (
              <p id={titleId} className={styles.intro}>
                Connect your investment accounts so<br />
                Agents can help your Agent<br />
                save your investments.
              </p>
            )}
            <div
              className={`${styles.errorSlot}${message ? ` ${styles.errorSlotOpen}` : ''}`}
              aria-hidden={!messageOpen || !message}
            >
              {message ? (
                <p
                  className={`${styles.error}${messageOpen ? ` ${styles.errorVisible}` : ''}`}
                  role={messageOpen ? 'alert' : undefined}
                >
                  {message}
                </p>
              ) : null}
            </div>
            {view === 'connected' ? (
              <div className={styles.connectSection}>
                <p className={styles.subcopy}>Connect another?</p>
                <button
                  type="button"
                  disabled={Boolean(connecting)}
                  aria-busy={Boolean(connecting)}
                  onClick={() => void connect()}
                  className={styles.connect}
                >
                  {connecting === 'syncing' ? 'Syncing account…' : connecting ? 'Opening connection…' : 'Connect Investment Accounts'}
                </button>
              </div>
            ) : (
              <button
                type="button"
                disabled={Boolean(connecting)}
                aria-busy={Boolean(connecting)}
                onClick={() => void connect()}
                className={styles.connect}
              >
                {connecting === 'syncing' ? 'Syncing account…' : connecting ? 'Opening connection…' : 'Connect Investment Accounts'}
              </button>
            )}
            <button type="button" className={styles.dismiss} onClick={dismiss} disabled={Boolean(connecting)}>
              <span className={styles.dismissLabel}>{view === 'connected' ? 'Close' : 'Not Now'}</span>
            </button>
          </>
        )}
      </div>
    </dialog>
  );
}

/** Opens on Home after that page has opened, until brokerage is connected. Not Now hides it until the next Home visit. */
const CONNECT_PROMPT_ENABLED = true;

/** Only My Account reloads after a sync; other pages show the Account Connected modal instead. */
function isOwnProfilePage(): boolean {
  return typeof document !== 'undefined' && document.body.dataset.ownProfile === '1';
}

export default function ConnectInvestmentPrompt() {
  const { email, authSessionLoading } = useUser();
  const guestPreview = useGuestPreview();
  const pathname = usePathname();
  const router = useRouter();
  const onHome = pathname === '/';
  const [connection, setConnection] = useState<{
    status: ConnectionStatus;
    configured: boolean;
    institution: string;
  } | null>(null);
  const [dismissed, setDismissed] = useState(false);
  const [homeOpened, setHomeOpened] = useState(false);
  const [onOwnProfile, setOnOwnProfile] = useState(false);
  const [view, setView] = useState<PromptView>(() => (
    readConnectionReturn() === 'connected' ? 'connected' : 'connect'
  ));
  /** After a successful connect, “Connect another” re-opens the connect modal even though status is connected. */
  const [connectingAnother, setConnectingAnother] = useState(false);
  /** Settings / off-Home portal success — show Account Connected even when not on `/`. */
  const [forceConnected, setForceConnected] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [dialogKey, setDialogKey] = useState(0);
  const pathHandled = useRef<string | null>(null);
  const returnResult = useRef(readConnectionReturn());
  const syncingPortalRef = useRef(false);
  const refreshAfterPortalRef = useRef<(result: InvestmentPortalResult) => Promise<void>>(async () => {});

  useEffect(() => {
    try {
      sessionStorage.removeItem(LEGACY_DISMISSED_KEY);
    } catch {
      // Storage may be unavailable.
    }
  }, []);

  // Suppress while the account Settings modal is open.
  useEffect(() => {
    const onSettingsModal = (event: Event) => {
      const detail = (event as CustomEvent<{ open?: boolean }>).detail;
      setSettingsOpen(Boolean(detail?.open));
    };
    window.addEventListener('arells:settings-modal', onSettingsModal);
    return () => window.removeEventListener('arells:settings-modal', onSettingsModal);
  }, []);

  // Wait for signed-in Home to open before showing — never during / after sign-in itself.
  useEffect(() => {
    if (!onHome) {
      setHomeOpened(false);
      return;
    }
    const markOpened = () => setHomeOpened(true);
    window.addEventListener(HOME_OPENED_EVENT, markOpened);
    return () => window.removeEventListener(HOME_OPENED_EVENT, markOpened);
  }, [onHome]);

  // Track own profile page mounts so the prompt shows on every My Account page load.
  useEffect(() => {
    if (onHome) {
      setOnOwnProfile(false);
      return;
    }
    setOnOwnProfile(typeof document !== 'undefined' && document.body.dataset.ownProfile === '1');
    const markOwnProfile = () => setOnOwnProfile(true);
    window.addEventListener(OWN_PROFILE_OPENED_EVENT, markOwnProfile);
    return () => window.removeEventListener(OWN_PROFILE_OPENED_EVENT, markOwnProfile);
  }, [onHome, pathname]);

  // Settings (and other off-Home) connects announce success so this modal can open anywhere.
  useEffect(() => {
    if (authSessionLoading || !email || guestPreview) return;
    const onConnected = () => {
      setForceConnected(true);
      setView('connected');
      setConnectingAnother(false);
      setDismissed(false);
      setDialogKey((value) => value + 1);
      void fetch('/api/investment-connections', {
        credentials: 'same-origin',
        cache: 'no-store',
      })
        .then(async (response) => {
          if (!response.ok) return;
          const parsed = parseConnectionPayload(await response.json());
          if (parsed) setConnection(parsed);
        })
        .catch(() => {
          // Still show the success shell with the fallback institution name.
          setConnection((current) => current ?? {
            status: 'connected',
            configured: true,
            institution: 'Investment',
          });
        });
    };
    window.addEventListener(INVESTMENT_CONNECTED_EVENT, onConnected);
    return () => window.removeEventListener(INVESTMENT_CONNECTED_EVENT, onConnected);
  }, [authSessionLoading, email, guestPreview]);

  // Catch callback results even when COOP causes `popup.closed` to fire early while the user is still in SnapTrade.
  useEffect(() => {
    if (authSessionLoading || !email || guestPreview) return;
    return subscribeInvestmentPortalResult((result) => {
      if (settingsOpen && result !== 'connected' && result !== 'pending') return;
      void refreshAfterPortalRef.current(result);
    });
  }, [authSessionLoading, email, guestPreview, settingsOpen]);

  useEffect(() => {
    if (authSessionLoading) return;
    if (!email) {
      setConnection(null);
      setDismissed(false);
      setHomeOpened(false);
      setView('connect');
      setConnectingAnother(false);
      pathHandled.current = null;
      returnResult.current = null;
      return;
    }
    if (guestPreview) {
      setConnection(null);
      return;
    }

    // Portal-return query (full-page redirect fallback): sync once right after connect, then clear the query param.
    let shouldSyncAfterRedirect = false;
    if (pathHandled.current !== pathname) {
      pathHandled.current = pathname;
      const result = returnResult.current ?? readConnectionReturn();
      returnResult.current = result;
      if (result) clearConnectionReturnQuery();
      if (result === 'connected') {
        shouldSyncAfterRedirect = true;
        setView('syncing');
        setConnectingAnother(false);
        setDismissed(false);
        setForceConnected(true);
      } else if (result === 'pending') {
        shouldSyncAfterRedirect = true;
        setView('syncing');
        setDismissed(false);
        setForceConnected(true);
      } else if (result === 'abandoned' || result === 'busy') {
        setDismissed(true);
      } else {
        setDismissed(false);
      }
    }

    const controller = new AbortController();
    void (async () => {
      if (shouldSyncAfterRedirect) {
        returnResult.current = null;
        const synced = await syncConnectedInvestments();
        if (!controller.signal.aborted) {
          if (synced) {
            const parsed = parseConnectionPayload(synced);
            if (parsed) setConnection(parsed);
          }
          if (isOwnProfilePage()) {
            window.location.reload();
            return;
          }
          router.refresh();
          setView('connected');
          setConnectingAnother(false);
          setDismissed(false);
          setForceConnected(true);
          setDialogKey((value) => value + 1);
          return;
        }
      }
      try {
        const response = await fetch('/api/investment-connections', {
          credentials: 'same-origin',
          cache: 'no-store',
          signal: controller.signal,
        });
        if (!response.ok || controller.signal.aborted) return;
        const parsed = parseConnectionPayload(await response.json());
        if (!controller.signal.aborted && parsed) setConnection(parsed);
      } catch {
        // The signed-in pages stay usable if connection status can't be fetched.
      }
    })();
    return () => controller.abort();
  }, [authSessionLoading, email, guestPreview, pathname, onHome]);

  async function refreshAfterPortal(result: InvestmentPortalResult) {
    if (result === 'connected' || result === 'pending') {
      if (syncingPortalRef.current) return;
      syncingPortalRef.current = true;
      setView('syncing');
      setConnectingAnother(false);
      setDismissed(false);
      setForceConnected(true);
      try {
        const synced = await syncConnectedInvestments();
        if (synced) {
          const parsed = parseConnectionPayload(synced);
          if (parsed) setConnection(parsed);
        }
        returnResult.current = null;
        if (isOwnProfilePage()) {
          window.location.reload();
          return;
        }
        router.refresh();
        setView('connected');
        setConnectingAnother(false);
        setDismissed(false);
        setForceConnected(true);
        setDialogKey((value) => value + 1);
        return;
      } finally {
        syncingPortalRef.current = false;
      }
      return;
    }
    if (result === 'closed') {
      // Never cancel on `closed`: COOP on SnapTrade/brokerages sets `popup.closed = true` while the user is still connecting.
      // The persistent BroadcastChannel listener above will catch the real callback result when they finish.
      return;
    }
    if (
      result === 'abandoned'
      || result === 'expired'
      || result === 'busy'
      || result === 'error'
      || result === 'signin'
    ) {
      // Explicit portal cancel/error — drop the unfinished attempt so Home/Settings don’t stay “waiting”.
      try {
        await fetch('/api/investment-connections', {
          method: 'POST',
          credentials: 'same-origin',
          cache: 'no-store',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ action: 'cancel' }),
        });
      } catch {
        // Status refresh below still runs.
      }
      try {
        const response = await fetch('/api/investment-connections', {
          credentials: 'same-origin',
          cache: 'no-store',
        });
        if (response.ok) {
          const parsed = parseConnectionPayload(await response.json());
          if (parsed) setConnection(parsed);
        }
      } catch {
        // Stay on the current prompt if status can't refresh.
      }
      return;
    }
  }
  refreshAfterPortalRef.current = refreshAfterPortal;

  const showForcedConnected = forceConnected && (view === 'connected' || view === 'syncing');
  // Home waits for its own open event so the prompt never covers sign-in; other signed-in pages show right away.
  const readyToShow = !onHome || homeOpened;

  if (
    !CONNECT_PROMPT_ENABLED
    || !email
    || authSessionLoading
    || guestPreview
    || (settingsOpen && view !== 'syncing')
    || isExcludedPromptPath(pathname)
    || !connection
    || dismissed
    || (!showForcedConnected && !readyToShow)
  ) {
    return null;
  }

  // Hide the default connect prompt once linked — unless they chose “Connect another”.
  if (view === 'connect' && connection.status === 'connected' && !connectingAnother) {
    return null;
  }

  return (
    <ConnectInvestmentDialog
      key={`${view}-${dialogKey}`}
      view={view}
      institution={connection.institution}
      configured={connection.configured}
      onDismiss={() => {
        setDismissed(true);
        setView('connect');
        setConnectingAnother(false);
        setForceConnected(false);
        returnResult.current = null;
      }}
      onConnectAnother={() => {
        setConnectingAnother(true);
        setForceConnected(true);
        setView('connect');
        setDialogKey((value) => value + 1);
      }}
      onPortalResult={refreshAfterPortal}
    />
  );
}
