'use client';

import { useRouter } from 'next/navigation';
import { useEffect, useLayoutEffect, useRef, useState, type FormEvent, type MouseEvent } from 'react';
import { useUser } from '../../context/UserContext';
import {
  openInvestmentConnectionPopupShell,
  openInvestmentConnectionPortal,
  subscribeInvestmentPortalResult,
  syncConnectedInvestments,
} from '../../lib/investmentConnectionPortal';
import type { AgentOwnerView, HandleAvailability } from '../../lib/server/agentProfiles';
import styles from './AgentAccount.module.css';

type Connections = {
  status: 'disconnected' | 'pending' | 'connected' | 'error';
  configured: boolean;
  connections: { id: string; name: string; status: string }[];
};
type ConnectionAction = 'start' | 'disconnect';
type UsernameState = 'idle' | 'checking' | 'available' | 'blocked';
type Note = { text: string; error?: boolean };
const CONNECTION_ENDPOINT = '/api/investment-connections';
const PROFILE_ENDPOINT = '/api/agent-profile';
const USERNAME_ENDPOINT = '/api/agent-profile/username';
const USERNAME = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const usernameError: Record<Exclude<HandleAvailability, 'available'>, string> = {
  exists: 'Username exists',
  unavailable: 'Username not available',
  invalid: 'Use 2–40 letters, numbers or hyphens.',
};
const unlockDate = new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric', year: 'numeric' });
const SETTINGS_BODY_SHORT_PX = 72;

function toUsername(value: string) {
  return value.normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase()
    .replace(/[\s_]+/g, '-').replace(/[^a-z0-9-]/g, '').replace(/-{2,}/g, '-').replace(/^-/, '');
}

function lockNote(until: string | null): Note | null {
  return until ? { text: `You can change your username again on ${unlockDate.format(new Date(until))}.` } : null;
}

/** Clicks on the transparent scrollport hit <dialog>; clicks on the card hit `.dialogPanel`. */
function outsideDialog(event: MouseEvent<HTMLDialogElement>) {
  return event.target === event.currentTarget;
}

async function request<T>(url: string, method: 'GET' | 'POST' | 'PATCH', fallback: string, body?: object): Promise<T> {
  const response = await fetch(url, {
    method,
    credentials: 'same-origin',
    cache: 'no-store',
    ...(body && { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }),
  });
  const data = await response.json().catch(() => null);
  if (!response.ok || !data) {
    throw Object.assign(new Error(typeof data?.error === 'string' ? data.error : fallback), { status: response.status });
  }
  return data as T;
}

export default function AgentSettings({ owner, ownProfile }: {
  owner: Pick<AgentOwnerView, 'id' | 'handle' | 'handleLockedUntil'>;
  /** False for the local preview, which shows the tester's Settings on a public agent's page. */
  ownProfile: boolean;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const disconnectDialog = useRef<HTMLDialogElement>(null);
  const disconnectPressedBackdrop = useRef(false);
  const triggered = useRef(false);
  const connectionRequest = useRef(0);
  const router = useRouter();
  const { signOut } = useUser();
  const [connections, setConnections] = useState<Connections | null>(null);
  const [loadingConnections, setLoadingConnections] = useState(false);
  const [connectionError, setConnectionError] = useState('');
  const [busy, setBusy] = useState<string | null>(null);
  const [message, setMessage] = useState<Note | null>(null);
  const [connectNotice, setConnectNotice] = useState('');
  const [connectNoticeText, setConnectNoticeText] = useState('');
  const [connectNoticeOpen, setConnectNoticeOpen] = useState(false);
  // Open + disconnect: short loader shell → height-down + fade-in of username / connections / questions.
  const [settingsBodyLoader, setSettingsBodyLoader] = useState(false);
  const [settingsBodyLoaderFading, setSettingsBodyLoaderFading] = useState(false);
  const [settingsBodyVisible, setSettingsBodyVisible] = useState(true);
  const [settingsBodyHeight, setSettingsBodyHeight] = useState<number | 'auto'>('auto');
  const [paintedConnections, setPaintedConnections] = useState<Connections | null>(null);
  const [pendingDisconnectMessage, setPendingDisconnectMessage] = useState(false);
  const [pendingConnectMessage, setPendingConnectMessage] = useState(false);
  const [disconnectTarget, setDisconnectTarget] = useState<{ id: string; name: string } | null>(null);
  const settingsBodyRef = useRef<HTMLDivElement>(null);
  const settingsBodyFadeRef = useRef<HTMLDivElement>(null);
  const settingsSyncingPortalRef = useRef(false);
  const pressedBackdrop = useRef(false);
  const disconnectBusy = busy === 'disconnect';
  const bodyBusy = disconnectBusy || loadingConnections;
  const [handle, setHandle] = useState(owner.handle);
  const [lockedUntil, setLockedUntil] = useState(owner.handleLockedUntil);
  const [username, setUsername] = useState(owner.handle);
  const [usernameState, setUsernameState] = useState<UsernameState>('idle');
  const [usernameNote, setUsernameNote] = useState<Note | null>(null);
  const usernameTimer = useRef<number | undefined>(undefined);
  const usernameCheck = useRef(0);

  async function loadConnections() {
    const requestId = ++connectionRequest.current;
    setLoadingConnections(true);
    setConnectionError('');
    try {
      const current = await request<Connections>(CONNECTION_ENDPOINT, 'GET', 'Couldn’t load your connections.');
      if (requestId === connectionRequest.current) setConnections(current);
    } catch (error) {
      if (requestId === connectionRequest.current) {
        setConnections(null);
        setConnectionError(error instanceof Error ? error.message : 'Couldn’t load your connections.');
      }
    } finally {
      if (requestId === connectionRequest.current) setLoadingConnections(false);
    }
  }

  function resetUsername(current: string, until: string | null) {
    window.clearTimeout(usernameTimer.current);
    usernameCheck.current++;
    setUsername(current);
    setUsernameState('idle');
    // Set here rather than while rendering so the server and browser never format the date differently.
    setUsernameNote(lockNote(until));
  }

  // Same expand + fade as the Home connect-investment modal.
  useEffect(() => {
    if (connectNotice) {
      setConnectNoticeText(connectNotice);
      setConnectNoticeOpen(false);
      const show = window.setTimeout(() => setConnectNoticeOpen(true), 48);
      return () => window.clearTimeout(show);
    }
    setConnectNoticeOpen(false);
    const clear = window.setTimeout(() => setConnectNoticeText(''), 500);
    return () => window.clearTimeout(clear);
  }, [connectNotice]);

  // Keep the last painted connections while the body loader runs so content doesn’t pop.
  useEffect(() => {
    if (!bodyBusy && !settingsBodyLoader) setPaintedConnections(connections);
  }, [connections, bodyBusy, settingsBodyLoader]);

  useLayoutEffect(() => {
    if (!bodyBusy) return;
    const node = settingsBodyRef.current;
    const current = node?.getBoundingClientRect().height ?? SETTINGS_BODY_SHORT_PX;
    setSettingsBodyLoader(true);
    setSettingsBodyLoaderFading(false);
    setSettingsBodyVisible(false);
    if (current <= SETTINGS_BODY_SHORT_PX + 1) {
      setSettingsBodyHeight(SETTINGS_BODY_SHORT_PX);
      return;
    }
    setSettingsBodyHeight(current);
    let inner = 0;
    const outer = window.requestAnimationFrame(() => {
      inner = window.requestAnimationFrame(() => setSettingsBodyHeight(SETTINGS_BODY_SHORT_PX));
    });
    return () => {
      window.cancelAnimationFrame(outer);
      window.cancelAnimationFrame(inner);
    };
  }, [bodyBusy]);

  useLayoutEffect(() => {
    if (bodyBusy || !settingsBodyLoader || settingsBodyLoaderFading) return;
    if (paintedConnections !== connections) {
      setPaintedConnections(connections);
      return;
    }
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
      setSettingsBodyHeight('auto');
      setSettingsBodyLoader(false);
      setSettingsBodyLoaderFading(false);
      setSettingsBodyVisible(true);
      return;
    }
    setSettingsBodyHeight(SETTINGS_BODY_SHORT_PX);
    setSettingsBodyVisible(false);
    let inner = 0;
    const outer = window.requestAnimationFrame(() => {
      inner = window.requestAnimationFrame(() => {
        const target = settingsBodyFadeRef.current?.scrollHeight ?? SETTINGS_BODY_SHORT_PX;
        setSettingsBodyLoaderFading(true);
        setSettingsBodyVisible(true);
        setSettingsBodyHeight(Math.max(target, SETTINGS_BODY_SHORT_PX));
      });
    });
    return () => {
      window.cancelAnimationFrame(outer);
      window.cancelAnimationFrame(inner);
    };
  }, [bodyBusy, settingsBodyLoader, settingsBodyLoaderFading, connections, paintedConnections]);

  function openSettings() {
    if (!dialog.current || dialog.current.open) return;
    setMessage(null);
    setPendingDisconnectMessage(false);
    setPendingConnectMessage(false);
    setDisconnectTarget(null);
    setConnectNotice('');
    resetUsername(handle, lockedUntil);
    setPaintedConnections(null);
    setSettingsBodyVisible(false);
    setSettingsBodyHeight(SETTINGS_BODY_SHORT_PX);
    setSettingsBodyLoader(true);
    setSettingsBodyLoaderFading(false);
    dialog.current.showModal();
    window.dispatchEvent(new CustomEvent('arells:settings-modal', { detail: { open: true } }));
    void loadConnections();
  }

  function resetSettingsBody() {
    setSettingsBodyLoader(false);
    setSettingsBodyLoaderFading(false);
    setSettingsBodyVisible(true);
    setSettingsBodyHeight('auto');
    setPendingDisconnectMessage(false);
    setPendingConnectMessage(false);
    setDisconnectTarget(null);
  }

  useEffect(() => {
    const node = disconnectDialog.current;
    if (!node) return;
    if (disconnectTarget && !node.open) node.showModal();
    if (!disconnectTarget && node.open) {
      delete node.dataset.closing;
      node.close();
    }
  }, [disconnectTarget]);

  function closeDisconnectConfirm() {
    const node = disconnectDialog.current;
    if (!node?.open || node.dataset.closing !== undefined) {
      setDisconnectTarget(null);
      return;
    }
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
      node.close();
      setDisconnectTarget(null);
      return;
    }
    node.dataset.closing = '';
  }

  function confirmDisconnect() {
    if (!disconnectTarget || busy) return;
    const { id } = disconnectTarget;
    setDisconnectTarget(null);
    changeConnection('disconnect', id);
  }

  function changeUsername(value: string) {
    const next = toUsername(value);
    window.clearTimeout(usernameTimer.current);
    const check = ++usernameCheck.current;
    setUsername(next);
    setUsernameNote(null);
    if (next === handle) {
      setUsernameState('idle');
      return;
    }
    setUsernameState('checking');
    usernameTimer.current = window.setTimeout(() => { void checkUsername(next, check); }, 500);
  }

  async function checkUsername(value: string, check: number) {
    let status: HandleAvailability = 'invalid';
    if (value.length >= 2 && value.length <= 40 && USERNAME.test(value)) {
      try {
        ({ status } = await request<{ status: HandleAvailability }>(
          `${USERNAME_ENDPOINT}?handle=${encodeURIComponent(value)}`, 'GET', 'Couldn’t check that username.'));
      } catch {
        // Saving checks again on the server, so a failed lookup shouldn't block it.
        status = 'available';
      }
    }
    if (check !== usernameCheck.current) return;
    setUsernameState(status === 'available' ? 'available' : 'blocked');
    setUsernameNote(status === 'available' ? null : { text: usernameError[status], error: true });
  }

  function saveUsername(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (usernameState !== 'available' || lockedUntil) return;
    void run('username', async () => {
      try {
        const { profile } = await request<{ profile: Pick<AgentOwnerView, 'handle' | 'handleLockedUntil'> }>(
          PROFILE_ENDPOINT, 'PATCH', 'Couldn’t save your username.', { id: owner.id, handle: username });
        setHandle(profile.handle);
        setLockedUntil(profile.handleLockedUntil);
        resetUsername(profile.handle, profile.handleLockedUntil);
        closeSettings();
        if (ownProfile) router.replace(`/${profile.handle}`);
        else router.refresh();
      } catch (error) {
        const status = (error as { status?: number }).status;
        // Taken, not available or still waiting: trying the same username again would fail the same way.
        setUsernameState(status === 400 || status === 409 || status === 429 ? 'blocked' : 'available');
        setUsernameNote({ text: error instanceof Error ? error.message : 'Couldn’t save your username.', error: true });
      }
    }, 'Couldn’t save your username.');
  }

  function closeSettings() {
    const node = dialog.current;
    if (!node?.open || node.dataset.closing !== undefined) return;
    // Reduced motion turns the fade off, so no animationend would ever close the dialog.
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
      node.close();
      return;
    }
    node.dataset.closing = '';
  }

  async function run(action: string, task: () => Promise<void | 'navigating'>, fallback: string) {
    if (triggered.current) return;
    triggered.current = true;
    setBusy(action);
    setMessage(null);
    let keepBusy = false;
    try {
      keepBusy = (await task()) === 'navigating';
    } catch (error) {
      setMessage({ text: error instanceof Error ? error.message : fallback, error: true });
    } finally {
      triggered.current = keepBusy;
      if (!keepBusy) setBusy(null);
    }
  }

  function startConnection(connectionId?: string) {
    // Open during the click gesture. Awaiting the portal URL first lets the browser block
    // the popup and fall back to a full-page assign — which tears down Settings.
    const shell = openInvestmentConnectionPopupShell();
    if (!shell) {
      setConnectNotice('Allow popups to connect an investment account.');
      return;
    }
    changeConnection('start', connectionId, shell);
  }

  function changeConnection(action: ConnectionAction, connectionId?: string, portalShell?: Window | null) {
    void run(action, async () => {
      try {
        const data = await request<{ url?: string }>(
          CONNECTION_ENDPOINT, 'POST', 'Couldn’t update your connection.',
          { action, ...(connectionId ? { connectionId } : {}) },
        );
        if (action === 'start') {
          const url = data.url ? new URL(data.url) : null;
          if (url?.protocol !== 'https:') {
            try { portalShell?.close(); } catch { /* already gone */ }
            throw new Error('Couldn’t open the connection portal.');
          }
          // Shell was opened on click so Settings isn’t replaced by a full-page OAuth redirect.
          const result = await openInvestmentConnectionPortal(url.href, portalShell);
          if (result === 'closed') {
            // Never cancel on `closed`: COOP on SnapTrade/brokerages flips `popup.closed` while the user is still connecting.
            return;
          }
          if (result === 'signin') throw new Error('Sign in again to connect an investment account.');
          if (result === 'abandoned' || result === 'expired' || result === 'error' || result === 'busy') {
            await request(CONNECTION_ENDPOINT, 'POST', 'Couldn’t update your connection.', { action: 'cancel' })
              .catch(() => undefined);
          }
          if (result === 'connected' || result === 'pending') {
            if (ownProfile) {
              // ConnectInvestmentPrompt shows the syncing modal on top of Settings, syncs, and reloads My Account.
              return;
            }
            if (settingsSyncingPortalRef.current) return;
            settingsSyncingPortalRef.current = true;
            try {
              await syncConnectedInvestments();
            } finally {
              settingsSyncingPortalRef.current = false;
            }
          }
          await loadConnections();
          router.refresh();
          // Stay in Settings — don’t hand off to the Home “Account Connected” modal.
          if (result === 'connected') setPendingConnectMessage(true);
          return;
        }
        // Show after the body fade-in so the status line doesn’t pop the layout.
        setPendingDisconnectMessage(true);
      } catch (error) {
        try { portalShell?.close(); } catch { /* already gone */ }
        if (action === 'start') {
          setConnectNotice('Connection error');
          return;
        }
        throw error;
      } finally {
        if (action !== 'start') {
          // A disconnect can already have removed local data even if the provider reports an error.
          await loadConnections();
          router.refresh();
        }
      }
    }, 'Couldn’t update your connection.');
  }

  useEffect(() => {
    if (settingsBodyLoader || !pendingDisconnectMessage) return;
    setMessage({ text: 'Investment account disconnected.' });
    setPendingDisconnectMessage(false);
  }, [settingsBodyLoader, pendingDisconnectMessage]);

  useEffect(() => {
    if (settingsBodyLoader || !pendingConnectMessage) return;
    setMessage({ text: 'Investment account connected.' });
    setPendingConnectMessage(false);
  }, [settingsBodyLoader, pendingConnectMessage]);

  useEffect(() => {
    return subscribeInvestmentPortalResult((result) => {
      if (!dialog.current?.open || ownProfile) return;
      if (result === 'connected' || result === 'pending') {
        if (settingsSyncingPortalRef.current) return;
        settingsSyncingPortalRef.current = true;
        void syncConnectedInvestments()
          .then(async () => {
            await loadConnections();
            router.refresh();
            if (result === 'connected') setPendingConnectMessage(true);
          })
          .finally(() => {
            settingsSyncingPortalRef.current = false;
          });
      }
    });
  }, [ownProfile, router]);

  function logout() {
    void run('logout', async () => {
      if (!(await signOut())) throw new Error('Couldn’t log out. Please try again.');
      window.location.replace('/');
      // Keep "Logging out…" until the document unloads after redirect.
      return 'navigating';
    }, 'Couldn’t log out. Please try again.');
  }

  return (
    <>
      <button type="button" className={styles.iconButton} aria-label="Settings"
        aria-haspopup="dialog" onClick={openSettings}>
        <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"
          strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <circle cx="12" cy="12" r="3" />
          <path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9c.26.6.85 1 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1Z" />
        </svg>
      </button>
      <dialog ref={dialog} className={styles.dialog} aria-labelledby="agent-settings-title"
        onCancel={(event) => {
          event.preventDefault();
          if (!busy) closeSettings();
        }}
        // A text selection dragged out of the box ends on the backdrop, so the press must start there too.
        onPointerDown={(event) => { pressedBackdrop.current = outsideDialog(event); }}
        onClick={(event) => {
          if (pressedBackdrop.current && outsideDialog(event) && !busy) closeSettings();
          pressedBackdrop.current = false;
        }}
        onAnimationEnd={(event) => {
          if (event.target === event.currentTarget && event.currentTarget.dataset.closing !== undefined) {
            event.currentTarget.close();
          }
        }}
        onClose={(event) => {
          delete event.currentTarget.dataset.closing;
          window.dispatchEvent(new CustomEvent('arells:settings-modal', { detail: { open: false } }));
          resetSettingsBody();
        }}>
        <div className={styles.dialogPanel}>
          <div className={styles.dialogHeader}>
            <h2 id="agent-settings-title">Settings</h2>
            <button type="button" className={styles.close} disabled={Boolean(busy)}
              onClick={closeSettings} aria-label="Close settings">×</button>
          </div>
          {message && <p className={styles.status} data-error={Boolean(message.error)}
            role={message.error ? 'alert' : 'status'}>{message.text}</p>}

          <div
            ref={settingsBodyRef}
            className={`${styles.settingsBody}${settingsBodyHeight !== 'auto' ? ` ${styles.settingsBodyAnimating}` : ''}`}
            style={settingsBodyHeight === 'auto' ? undefined : { height: settingsBodyHeight }}
            aria-busy={bodyBusy || (settingsBodyLoader && !settingsBodyLoaderFading) || undefined}
            onTransitionEnd={(event) => {
              if (event.target !== event.currentTarget || event.propertyName !== 'height') return;
              if (settingsBodyLoaderFading || !settingsBodyLoader) setSettingsBodyHeight('auto');
            }}
          >
            {settingsBodyLoader && (
              <div
                className={`${styles.settingsBodyLoader}${settingsBodyLoaderFading ? ` ${styles.settingsBodyLoaderFadeOut}` : ''}`}
                role="status"
                aria-label="Updating connections"
                aria-hidden={settingsBodyLoaderFading || undefined}
                onTransitionEnd={(event) => {
                  if (event.propertyName !== 'opacity' || !settingsBodyLoaderFading) return;
                  setSettingsBodyLoader(false);
                  setSettingsBodyLoaderFading(false);
                }}
              >
                <span className={styles.settingsBodyLoaderRing} aria-hidden="true" />
              </div>
            )}
            <div
              ref={settingsBodyFadeRef}
              className={`${styles.settingsBodyFade}${settingsBodyVisible ? ` ${styles.settingsBodyFadeVisible}` : ''}`}
            >
              <form className={styles.section} onSubmit={saveUsername}>
                <label className={styles.label} htmlFor="agent-settings-username">Username</label>
                <div className={styles.usernameField} data-invalid={usernameState === 'blocked'}>
                  <span aria-hidden="true">@</span>
                  <input id="agent-settings-username" className={styles.input} value={username} maxLength={40}
                    autoComplete="off" autoCapitalize="none" autoCorrect="off" spellCheck={false}
                    disabled={Boolean(lockedUntil) || Boolean(busy)} aria-invalid={usernameState === 'blocked'}
                    aria-describedby={usernameNote ? 'agent-settings-username-note' : undefined}
                    onChange={(event) => changeUsername(event.target.value)} />
                </div>
                {usernameNote && <p id="agent-settings-username-note" className={`${styles.note} ${styles.usernameHint}`}
                  data-error={Boolean(usernameNote.error)} role={usernameNote.error ? 'alert' : undefined}>{usernameNote.text}</p>}
                <div className={styles.actions}>
                  <button type="submit" className={styles.button}
                    disabled={Boolean(busy) || Boolean(lockedUntil) || usernameState !== 'available'}>
                    {busy === 'username' ? 'Saving…' : 'Save username'}
                  </button>
                </div>
              </form>

              {!!paintedConnections?.connections.length && (
                <section className={styles.section} aria-label="Connected Accounts">
                  <h3 className={styles.connectedAccountsTitle}>Connected Accounts</h3>
                  <ul className={styles.connections}>
                    {paintedConnections.connections.map(({ id, name: connectionName, status }) => (
                      <li key={id} className={styles.connection}>
                        <div><strong>{connectionName}</strong></div>
                        <div className={styles.actions}>
                          {status === 'disabled' && (
                            <button
                              type="button"
                              className={`${styles.button} ${styles.more}`}
                              disabled={!paintedConnections.configured || Boolean(busy)}
                              onClick={() => startConnection(id)}
                            >
                              <span className={styles.moreText}>Reconnect</span>
                            </button>
                          )}
                          <button
                            type="button"
                            className={`${styles.button} ${styles.more}`}
                            disabled={!paintedConnections.configured || Boolean(busy)}
                            onClick={() => setDisconnectTarget({ id, name: connectionName })}
                          >
                            <span className={styles.moreText}>Disconnect Account</span>
                          </button>
                        </div>
                      </li>
                    ))}
                  </ul>
                </section>
              )}

              <section className={styles.section} aria-label="Investment connections">
                {!paintedConnections?.connections.length && (
                  <p className={styles.note}>Connect your investment accounts so Agents can help your Agent save your investments</p>
                )}
                {loadingConnections && !settingsBodyLoader && (
                  <p className={styles.note} role="status">Loading connections…</p>
                )}
                {connectionError && <p className={styles.note} role="alert">{connectionError}{' '}
                  <button type="button" className={styles.button} onClick={() => void loadConnections()} disabled={Boolean(busy)}>Retry</button>
                </p>}
                {paintedConnections && (
                  <>
                    <div className={styles.connectAccountsWrap}>
                      <div
                        className={`${styles.connectNoticeSlot}${connectNoticeText ? ` ${styles.connectNoticeSlotOpen}` : ''}`}
                        aria-hidden={!connectNoticeOpen || !connectNoticeText}
                      >
                        {connectNoticeText ? (
                          <p
                            className={`${styles.connectNotice}${connectNoticeOpen ? ` ${styles.connectNoticeVisible}` : ''}`}
                            role={connectNoticeOpen ? 'alert' : undefined}
                          >
                            {connectNoticeText}
                          </p>
                        ) : null}
                      </div>
                      <div className={styles.actions}>
                        <button
                          type="button"
                          className={styles.connectAccounts}
                          disabled={Boolean(busy)}
                          aria-busy={busy === 'start'}
                          onClick={() => {
                            if (!paintedConnections.configured) {
                              setConnectNotice('Connection error');
                              return;
                            }
                            setConnectNotice('');
                            startConnection();
                          }}
                        >
                          {busy === 'start'
                            ? 'Opening connection…'
                            : paintedConnections.connections.length > 0
                              ? 'Connect More Investment Accounts'
                              : 'Connect Investment Accounts'}
                        </button>
                      </div>
                    </div>
                  </>
                )}
              </section>

              <section className={styles.section} aria-label="Contact us">
                <p className={styles.note}>Questions or concerns? Send us a message and we’ll help.</p>
                <div className={styles.actions}>
                  <a className={`${styles.linkButton} ${styles.accentOutline}`} href="/contact">
                    <span className={styles.accentLabel}>Contact Us</span>
                  </a>
                </div>
              </section>
            </div>
          </div>

          <div className={styles.dialogFooter}>
            <button type="button" className={`${styles.button} ${styles.accentOutline}`} onClick={logout} disabled={Boolean(busy)}>
              <span className={styles.accentLabel}>{busy === 'logout' ? 'Logging out…' : 'Log Out'}</span>
            </button>
          </div>
        </div>
      </dialog>
      <dialog
        ref={disconnectDialog}
        className={`${styles.dialog} ${styles.confirmDialog}`}
        aria-labelledby="disconnect-account-title"
        onCancel={(event) => {
          event.preventDefault();
          if (!busy) closeDisconnectConfirm();
        }}
        onPointerDown={(event) => { disconnectPressedBackdrop.current = outsideDialog(event); }}
        onClick={(event) => {
          if (disconnectPressedBackdrop.current && outsideDialog(event) && !busy) closeDisconnectConfirm();
          disconnectPressedBackdrop.current = false;
        }}
        onAnimationEnd={(event) => {
          if (event.target === event.currentTarget && event.currentTarget.dataset.closing !== undefined) {
            event.currentTarget.close();
            setDisconnectTarget(null);
          }
        }}
        onClose={() => {
          delete disconnectDialog.current?.dataset.closing;
          setDisconnectTarget(null);
        }}
      >
        <div className={`${styles.dialogPanel} ${styles.confirmPanel}`}>
          <h2 id="disconnect-account-title" className={styles.confirmTitle}>Are you sure?</h2>
          <div className={styles.confirmCopyBox}>
            <p className={styles.confirmCopy}>
              Disconnecting will ensure Agents
              <br />
              can’t help your investments
              <br />
              never die
            </p>
          </div>
          <div className={styles.confirmActions} role="group" aria-label="Confirm disconnect">
            <button
              type="button"
              className={`asset-range-button myinv-range-button ${styles.confirmAction}`}
              disabled={Boolean(busy)}
              onClick={confirmDisconnect}
            >
              Yes
            </button>
            <button
              type="button"
              className={`asset-range-button myinv-range-button ${styles.confirmAction}`}
              disabled={Boolean(busy)}
              onClick={closeDisconnectConfirm}
            >
              No
            </button>
          </div>
        </div>
      </dialog>
    </>
  );
}
