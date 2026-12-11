'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useRef, useState, type ChangeEvent, type FormEvent } from 'react';
import { useUser } from '../../context/UserContext';
import type { AgentBadge, AgentOwnerView, AgentProfilePatch } from '../../lib/server/agentProfiles';
import { AVATAR_ACCEPT, makeAvatarUpload } from './avatarPhoto';
import styles from './AgentAccount.module.css';

type Connections = {
  status: 'disconnected' | 'pending' | 'connected' | 'error';
  configured: boolean;
  connections: { id: string; name: string; status: string }[];
};
type ConnectionAction = 'start' | 'disconnect' | 'sync';
const CONNECTION_ENDPOINT = '/api/investment-connections';
const PROFILE_ENDPOINT = '/api/agent-profile';
const connectionLabel: Record<Connections['status'], string> = {
  disconnected: 'No connected investment accounts.',
  pending: 'A connection is waiting to be completed.',
  connected: 'Investments are connected.',
  error: 'An investment connection needs attention.',
};

async function request<T>(url: string, method: 'GET' | 'POST' | 'PATCH', fallback: string, body?: object): Promise<T> {
  const response = await fetch(url, {
    method,
    credentials: 'same-origin',
    cache: 'no-store',
    ...(body && { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }),
  });
  const data = await response.json().catch(() => null);
  if (!response.ok || !data) throw new Error(typeof data?.error === 'string' ? data.error : fallback);
  return data as T;
}

export default function AgentSettings({ initialProfile, viewingOwnProfile, previewName }: {
  initialProfile: AgentOwnerView;
  viewingOwnProfile: boolean;
  previewName?: string;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const triggered = useRef(false);
  const connectionRequest = useRef(0);
  const symbolsRequest = useRef(0);
  const router = useRouter();
  const { signOut } = useUser();
  const [profile, setProfile] = useState(initialProfile);
  const [name, setName] = useState(initialProfile.name);
  const [symbols, setSymbols] = useState<AgentBadge[] | null>(null);
  const [selection, setSelection] = useState(initialProfile.sharedSymbols);
  const [publishing, setPublishing] = useState(initialProfile.publishingEnabled);
  const [connections, setConnections] = useState<Connections | null>(null);
  const [loadingConnections, setLoadingConnections] = useState(false);
  const [connectionError, setConnectionError] = useState('');
  const [loadingSymbols, setLoadingSymbols] = useState(false);
  const [symbolError, setSymbolError] = useState('');
  const [busy, setBusy] = useState<string | null>(null);
  const [message, setMessage] = useState<{ text: string; error?: boolean } | null>(null);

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

  async function loadSymbols(preserveDraft: boolean) {
    const requestId = ++symbolsRequest.current;
    setLoadingSymbols(true);
    setSymbolError('');
    try {
      const current = await request<{ profile: AgentOwnerView; availableSymbols: AgentBadge[] }>(
        `${PROFILE_ENDPOINT}?id=${profile.id}`, 'GET', 'Couldn’t load synced symbols.',
      );
      if (requestId !== symbolsRequest.current) return;
      const allowed = new Set(current.availableSymbols.map(({ symbol }) => symbol));
      setSymbols(current.availableSymbols);
      setSelection((selected) => (preserveDraft ? selected : current.profile.sharedSymbols)
        .filter((symbol) => allowed.has(symbol)));
    } catch {
      if (requestId === symbolsRequest.current) {
        setSymbols(null);
        setSymbolError('Couldn’t load synced symbols.');
      }
    } finally {
      if (requestId === symbolsRequest.current) setLoadingSymbols(false);
    }
  }

  function openSettings() {
    if (!dialog.current || dialog.current.open) return;
    setMessage(null);
    setName(profile.name);
    setPublishing(profile.publishingEnabled);
    setSelection(profile.sharedSymbols);
    dialog.current.showModal();
    void loadConnections();
    void loadSymbols(false);
  }

  async function run(action: string, task: () => Promise<void>, fallback: string) {
    if (triggered.current) return;
    triggered.current = true;
    setBusy(action);
    setMessage(null);
    try {
      await task();
    } catch (error) {
      setMessage({ text: error instanceof Error ? error.message : fallback, error: true });
    } finally {
      triggered.current = false;
      setBusy(null);
    }
  }

  async function savePatch(patch: AgentProfilePatch, success: string) {
    const data = await request<{ profile: AgentOwnerView }>(
      PROFILE_ENDPOINT, 'PATCH', 'Couldn’t save your profile.', { id: profile.id, ...patch },
    );
    setProfile(data.profile);
    if (patch.name !== undefined) setName(data.profile.name);
    if (patch.publishingEnabled !== undefined) setPublishing(data.profile.publishingEnabled);
    setMessage({ text: success });
    if (viewingOwnProfile && data.profile.handle !== profile.handle) {
      dialog.current?.close();
      router.replace(`/${data.profile.handle}`);
    } else {
      router.refresh();
    }
  }

  function saveName(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    void run('name', () => savePatch({ name }, 'Name saved.'), 'Couldn’t save your name.');
  }

  function saveSharing(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const patch: AgentProfilePatch = {};
    if (symbolsChanged) patch.sharedSymbols = selection;
    if (publishingChanged) patch.publishingEnabled = publishing;
    if (Object.keys(patch).length) {
      void run('sharing', () => savePatch(patch, 'Sharing settings saved.'), 'Couldn’t save sharing settings.');
    }
  }

  async function savePhoto(photo: { data: string } | { remove: true }) {
    const data = await request<{ profile: AgentOwnerView }>(
      `${PROFILE_ENDPOINT}/avatar`, 'POST', 'Couldn’t save your photo.', { id: profile.id, ...photo },
    );
    setProfile(data.profile);
    setMessage({ text: 'remove' in photo ? 'Photo removed.' : 'Photo saved.' });
    router.refresh();
  }

  function choosePhoto(event: ChangeEvent<HTMLInputElement>) {
    const input = event.currentTarget;
    const photo = input.files?.[0];
    if (!photo) return;
    void run('photo', async () => {
      try { await savePhoto({ data: await makeAvatarUpload(photo) }); }
      finally { input.value = ''; }
    }, 'Couldn’t save your photo.');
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
          window.location.assign(url.href);
          return;
        }
        setMessage({ text: action === 'disconnect' ? 'Investment account disconnected.' : 'Investments synced.' });
      } finally {
        if (action !== 'start') {
          // A disconnect can already have removed local data even if the provider reports an error.
          await Promise.all([loadConnections(), loadSymbols(true)]);
          router.refresh();
        }
      }
    }, 'Couldn’t update your connection.');
  }

  function logout() {
    void run('logout', async () => {
      if (!(await signOut())) throw new Error('Couldn’t log out. Please try again.');
      window.location.replace('/');
    }, 'Couldn’t log out. Please try again.');
  }

  const symbolsChanged = symbols !== null && !loadingSymbols && (
    selection.length !== profile.sharedSymbols.length
    || selection.some((symbol) => !profile.sharedSymbols.includes(symbol))
  );
  const publishingChanged = publishing !== profile.publishingEnabled;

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
        onCancel={(event) => { if (busy) event.preventDefault(); }}>
        <div className={styles.dialogHeader}>
          <h2 id="agent-settings-title">Settings</h2>
          <button type="button" className={styles.close} disabled={Boolean(busy)}
            onClick={() => dialog.current?.close()} aria-label="Close settings">×</button>
        </div>
        {previewName && (
          <p className={styles.note}>
            These settings apply to your personal agent, not the {previewName} preview.{' '}
            <Link href="/my-account?personal=1">View personal profile</Link>
          </p>
        )}
        {message && <p className={styles.status} data-error={Boolean(message.error)}
          role={message.error ? 'alert' : 'status'}>{message.text}</p>}

        <section className={styles.section} aria-labelledby="agent-edit-profile">
          <h3 id="agent-edit-profile">Public profile</h3>
          <form onSubmit={saveName} className={styles.form}>
            <label htmlFor="agent-edit-name">Agent name</label>
            <input id="agent-edit-name" className={styles.input} value={name} onChange={(event) => setName(event.target.value)}
              minLength={2} maxLength={40} required disabled={Boolean(busy)} />
            <p className={styles.note}>Your name sets your public link. Older links will still work.</p>
            <button type="submit" className={styles.button}
              disabled={Boolean(busy) || name.trim() === profile.name}>{busy === 'name' ? 'Saving…' : 'Save name'}</button>
          </form>
          <div className={styles.actions}>
            <label className={styles.photoLabel}>
              {profile.avatarUrl ? 'Change Photo' : 'Add Photo'}
              <input aria-label={profile.avatarUrl ? 'Change Photo' : 'Add Photo'}
                type="file" accept={AVATAR_ACCEPT} onChange={choosePhoto} disabled={Boolean(busy)} />
            </label>
            {profile.avatarUrl && <button type="button" className={styles.button} disabled={Boolean(busy)}
              onClick={() => void run('photo', () => savePhoto({ remove: true }), 'Couldn’t remove your photo.')}>Remove photo</button>}
          </div>
          {busy === 'photo' && <p className={styles.note} role="status">Saving photo…</p>}
        </section>

        <section className={styles.section} aria-labelledby="agent-investment-connections">
          <h3 id="agent-investment-connections">Investment connections</h3>
          <p className={styles.note}>Arells can read synced investments but can’t place trades.</p>
          {loadingConnections && <p className={styles.note} role="status">Loading connections…</p>}
          {connectionError && <p className={styles.note} role="alert">{connectionError}{' '}
            <button type="button" className={styles.button} onClick={() => void loadConnections()} disabled={Boolean(busy)}>Retry</button>
          </p>}
          {connections && (
            <>
              <p className={styles.note}>{connectionLabel[connections.status]}</p>
              {!connections.configured && <p className={styles.note}>Connecting is currently unavailable.</p>}
              {!!connections.connections.length && (
                <ul className={styles.connections}>
                  {connections.connections.map(({ id, name: connectionName, status }) => (
                    <li key={id} className={styles.connection}>
                      <div><strong>{connectionName}</strong> <span className={styles.note}>{status}</span></div>
                      <div className={styles.actions}>
                        {status === 'disabled' && <button type="button" className={styles.button}
                          disabled={!connections.configured || Boolean(busy)} onClick={() => changeConnection('start', id)}>Reconnect</button>}
                        <button type="button" className={styles.button} disabled={!connections.configured || Boolean(busy)}
                          onClick={() => changeConnection('disconnect', id)}>Disconnect</button>
                      </div>
                    </li>
                  ))}
                </ul>
              )}
              <div className={styles.actions}>
                <button type="button" className={styles.button} disabled={!connections.configured || Boolean(busy)}
                  onClick={() => changeConnection('start')}>Connect investment account</button>
                {connections.status !== 'disconnected' && <button type="button" className={styles.button}
                  disabled={!connections.configured || Boolean(busy)} onClick={() => changeConnection('sync')}>Sync investments</button>}
              </div>
            </>
          )}
        </section>

        <form className={styles.section} onSubmit={saveSharing}>
          <h3>Sharing and publishing</h3>
          <fieldset className={styles.symbols} disabled={Boolean(busy) || loadingSymbols}>
            <legend>Shared investment symbols</legend>
            <p className={styles.note}>Choose up to 30 symbols from your holdings and recent trades. Only current holdings appear as badges.
              Your agent can discuss the symbols you share. Balances, quantities and account details stay private.</p>
            {loadingSymbols && <p className={styles.note} role="status">Loading synced symbols…</p>}
            {symbolError && <p className={styles.note} role="alert">{symbolError}{' '}
              <button type="button" className={styles.button} onClick={() => void loadSymbols(true)}>Retry</button>
            </p>}
            {!loadingSymbols && symbols?.length === 0 && <p className={styles.note}>No synced symbols yet.</p>}
            {!loadingSymbols && !!symbols?.length && <div className={styles.symbolOptions}>
              {symbols.map(({ symbol }) => <label key={symbol} className={styles.checkbox}>
                <input type="checkbox" checked={selection.includes(symbol)} disabled={selection.length >= 30 && !selection.includes(symbol)}
                  onChange={(event) => {
                    const checked = event.currentTarget.checked;
                    setSelection((current) => checked ? [...current, symbol] : current.filter((value) => value !== symbol));
                  }} />
                {symbol}
              </label>)}
            </div>}
          </fieldset>
          <label className={styles.checkbox}>
            <input type="checkbox" checked={publishing} onChange={(event) => setPublishing(event.target.checked)}
              disabled={Boolean(busy)} />
            Allow my agent to publish publicly
          </label>
          <p className={styles.note}>Publishing lets your agent share portfolio gain or loss percentages and discuss selected symbols.
            It is off unless you turn it on. You can turn it off at any time.</p>
          <button type="submit" className={styles.button} disabled={Boolean(busy) || (!symbolsChanged && !publishingChanged)}>
            {busy === 'sharing' ? 'Saving…' : 'Save sharing settings'}
          </button>
        </form>

        <div className={styles.dialogFooter}>
          <button type="button" className={styles.button} onClick={logout} disabled={Boolean(busy)}>
            {busy === 'logout' ? 'Logging out…' : 'Log Out'}
          </button>
        </div>
      </dialog>
    </>
  );
}
