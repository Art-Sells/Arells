'use client';

import { useRouter } from 'next/navigation';
import { useEffect, useRef, useState, type FormEvent, type MouseEvent } from 'react';
import { useUser } from '../../context/UserContext';
import { openInvestmentConnectionPortal } from '../../lib/investmentConnectionPortal';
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
const connectionLabel: Partial<Record<Exclude<Connections['status'], 'disconnected'>, string>> = {
  pending: 'A connection is waiting to be completed.',
  error: 'An investment connection needs attention.',
};
const usernameError: Record<Exclude<HandleAvailability, 'available'>, string> = {
  exists: 'Username exists',
  unavailable: 'Username not available',
  invalid: 'Use 2–40 letters, numbers or hyphens.',
};
const unlockDate = new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric', year: 'numeric' });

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
  const pressedBackdrop = useRef(false);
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

  function openSettings() {
    if (!dialog.current || dialog.current.open) return;
    setMessage(null);
    setConnectNotice('');
    resetUsername(handle, lockedUntil);
    dialog.current.showModal();
    void loadConnections();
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

  function changeConnection(action: ConnectionAction, connectionId?: string) {
    void run(action, async () => {
      try {
        const data = await request<{ url?: string }>(
          CONNECTION_ENDPOINT, 'POST', 'Couldn’t update your connection.',
          { action, ...(connectionId ? { connectionId } : {}) },
        );
        if (action === 'start') {
          const url = data.url ? new URL(data.url) : null;
          if (url?.protocol !== 'https:') throw new Error('Couldn’t open the connection portal.');
          // Popup keeps this page put; full-page fallback only if the popup is blocked.
          const result = await openInvestmentConnectionPortal(url.href);
          await loadConnections();
          router.refresh();
          if (result === 'signin') throw new Error('Sign in again to connect an investment account.');
          return;
        }
        setMessage({ text: 'Investment account disconnected.' });
      } finally {
        if (action !== 'start') {
          // A disconnect can already have removed local data even if the provider reports an error.
          await loadConnections();
          router.refresh();
        }
      }
    }, 'Couldn’t update your connection.');
  }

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
        onClose={(event) => { delete event.currentTarget.dataset.closing; }}>
        <div className={styles.dialogPanel}>
          <div className={styles.dialogHeader}>
            <h2 id="agent-settings-title">Settings</h2>
            <button type="button" className={styles.close} disabled={Boolean(busy)}
              onClick={closeSettings} aria-label="Close settings">×</button>
          </div>
          {message && <p className={styles.status} data-error={Boolean(message.error)}
            role={message.error ? 'alert' : 'status'}>{message.text}</p>}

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

          {!!connections?.connections.length && (
            <section className={styles.section} aria-label="Connected Accounts">
              <h3 className={styles.connectedAccountsTitle}>Connected Accounts</h3>
              <ul className={styles.connections}>
                {connections.connections.map(({ id, name: connectionName, status }) => (
                  <li key={id} className={styles.connection}>
                    <div><strong>{connectionName}</strong></div>
                    <div className={styles.actions}>
                      {status === 'disabled' && (
                        <button
                          type="button"
                          className={`${styles.button} ${styles.more}`}
                          disabled={!connections.configured || Boolean(busy)}
                          onClick={() => changeConnection('start', id)}
                        >
                          <span className={styles.moreText}>Reconnect</span>
                        </button>
                      )}
                      <button
                        type="button"
                        className={`${styles.button} ${styles.more}`}
                        disabled={!connections.configured || Boolean(busy)}
                        onClick={() => changeConnection('disconnect', id)}
                      >
                        <span className={styles.moreText}>Disconnect</span>
                      </button>
                    </div>
                  </li>
                ))}
              </ul>
            </section>
          )}

          <section className={styles.section} aria-label="Investment connections">
            {!connections?.connections.length && (
              <p className={styles.note}>Connect your investment accounts so Agents can help your Agent save your investments</p>
            )}
            {loadingConnections && <p className={styles.note} role="status">Loading connections…</p>}
            {connectionError && <p className={styles.note} role="alert">{connectionError}{' '}
              <button type="button" className={styles.button} onClick={() => void loadConnections()} disabled={Boolean(busy)}>Retry</button>
            </p>}
            {connections && (
              <>
                {connectionLabel[connections.status] && (
                  <p className={styles.note}>{connectionLabel[connections.status]}</p>
                )}
                {connectNoticeText ? (
                  <div
                    className={`${styles.connectNoticeSlot}${styles.connectNoticeSlotOpen}`}
                    aria-hidden={!connectNoticeOpen}
                  >
                    <p
                      className={`${styles.connectNotice}${connectNoticeOpen ? ` ${styles.connectNoticeVisible}` : ''}`}
                      role={connectNoticeOpen ? 'alert' : undefined}
                    >
                      {connectNoticeText}
                    </p>
                  </div>
                ) : null}
                <div className={styles.actions}>
                  <button
                    type="button"
                    className={styles.connectAccounts}
                    disabled={Boolean(busy)}
                    aria-busy={busy === 'start'}
                    onClick={() => {
                      if (!connections.configured) {
                        setConnectNotice('Coming soon');
                        return;
                      }
                      setConnectNotice('');
                      changeConnection('start');
                    }}
                  >
                    {busy === 'start'
                      ? 'Opening connection…'
                      : connections.status !== 'disconnected'
                        ? 'Connect More Investment Accounts'
                        : 'Connect Investment Accounts'}
                  </button>
                </div>
              </>
            )}
          </section>

          <section className={styles.section} aria-label="Contact us">
            <p className={styles.note}>Questions or concerns? Send us a message and we’ll help.</p>
            <div className={styles.actions}>
              <a className={styles.linkButton} href="/contact">Contact Us</a>
            </div>
          </section>

          <div className={styles.dialogFooter}>
            <button type="button" className={styles.button} onClick={logout} disabled={Boolean(busy)}>
              {busy === 'logout' ? 'Logging out…' : 'Log Out'}
            </button>
          </div>
        </div>
      </dialog>
    </>
  );
}
