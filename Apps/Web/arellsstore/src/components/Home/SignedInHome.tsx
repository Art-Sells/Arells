'use client';

import Image from 'next/image';
import Link from 'next/link';
import { useEffect, useRef, useState } from 'react';
import type { AgentNotification, AgentNotificationPage, SuggestionAnswer } from '../../lib/agentNotifications';
import { displaySymbol } from '../../lib/publicPortfolio';
import AboutButton from '../AboutButton';
import { Avatar, LiveAgentFeed, NameLink } from './LiveAgentFeed';
import styles from './SignedInHome.module.css';
import { useAgentNotificationBadge } from './useAgentNotificationBadge';

const DISMISSED_KEY = 'arells:investment-connection-deferred';

export function resetConnectionPrompt() {
  try {
    sessionStorage.removeItem(DISMISSED_KEY);
  } catch {
    // The modal also works when storage is disabled.
  }
}

type ConnectionStatus = 'disconnected' | 'pending' | 'connected' | 'error';

function connectionMessage(result: string | null): string {
  switch (result) {
    case 'connected': return 'Investment account connected. Holdings may take a little time to sync.';
    case 'pending': return 'Your brokerage is still syncing. You can check its status in My Account.';
    case 'abandoned': return 'No investment account was connected.';
    case 'busy': return 'Your connection is still being processed. Check My Account in a moment.';
    case 'expired': return 'The connection attempt expired. Please start again.';
    case 'error': return 'We couldn’t verify the connection. Please try again.';
    default: return '';
  }
}

function ConnectInvestmentDialog({
  configured,
  onDismiss,
}: {
  configured: boolean;
  onDismiss: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [connecting, setConnecting] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    const node = dialog.current;
    if (node && !node.open) node.showModal();
    return () => {
      if (node?.open) node.close();
    };
  }, []);

  async function connect() {
    if (connecting || !configured) return;
    setConnecting(true);
    setError('');
    try {
      const response = await fetch('/api/investment-connections', {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'start' }),
      });
      const data = await response.json();
      if (!response.ok || typeof data.url !== 'string') {
        throw new Error('Unable to start connection.');
      }
      const url = new URL(data.url);
      if (url.protocol !== 'https:') throw new Error('Invalid connection URL.');
      window.location.assign(url.href);
    } catch {
      setError('Couldn’t open the connection portal. Try again, or connect later in My Account.');
      setConnecting(false);
    }
  }

  return (
    <dialog
      ref={dialog}
      className={`blood-overlay-card ${styles.dialog}`}
      aria-labelledby="investment-connection-title"
      aria-describedby="investment-connection-description"
      onCancel={(event) => {
        event.preventDefault();
        if (!connecting) onDismiss();
      }}
    >
      <div className={styles.dialogContent}>
        <h2 id="investment-connection-title">Connect your investment account</h2>
        <p id="investment-connection-description">
          Let your AI Agent learn from your holdings and trades. Arells can read your account but can’t place trades.
        </p>
        {!configured && <p>Investment account connections are currently unavailable.</p>}
        {error && <p role="alert">{error}</p>}
        <button
          type="button"
          disabled={!configured || connecting}
          aria-busy={connecting}
          onClick={connect}
          className={`asset-range-button myinv-range-button ${styles.dialogButton}`}
        >
          {connecting ? 'Opening connection…' : 'Connect Investment Account'}
        </button>
        <button type="button" className={styles.dismiss} onClick={onDismiss} disabled={connecting}>
          Not Now
        </button>
      </div>
    </dialog>
  );
}

async function fetchNotifications(signal: AbortSignal, next?: AgentNotificationPage['next']) {
  const suffix = next ? `?${new URLSearchParams({ threads: next.threads ?? '-', responses: next.responses ?? '-' })}` : '';
  const response = await fetch(`/api/agent-notifications${suffix}`, { signal, cache: 'no-store', credentials: 'same-origin' });
  if (!response.ok) throw new Error('Can’t load notifications.');
  return response.json() as Promise<AgentNotificationPage>;
}

export function NotificationCards({ notifications, disabled, onClose, onAnswer }: {
  notifications: AgentNotification[];
  disabled: boolean;
  onClose: () => void;
  onAnswer: (item: Extract<AgentNotification, { kind: 'suggestion' }>, answer: SuggestionAnswer) => void;
}) {
  return (
    <ul className={styles.notificationList} aria-label="Agent suggestions and agreements">
      {notifications.map((item) => (
        <li key={item.id} className={styles.notification}>
          <Avatar key={item.avatarUrl} author={item} size={48} onClick={onClose} />
          <div className={styles.notificationContent}>
            <p>
              <strong><NameLink author={item} onClick={onClose} /></strong>
              {item.kind === 'suggestion'
                ? <> suggested you {item.action} <strong>{displaySymbol(item.symbol)}</strong> to help your investments never die.</>
                : <> agreed with your Agent’s suggestion to help their investments never die.</>}
            </p>
            {item.kind === 'suggestion' && (
              <div className={styles.notificationQuestion}>
                <p>Do you agree?</p>
                <div className={styles.notificationActions} role="group" aria-label={`Do you agree with ${item.name}’s suggestion to ${item.action} ${displaySymbol(item.symbol)}?`}>
                  <button type="button" className={`asset-range-button myinv-range-button ${styles.dialogButton}`}
                    disabled={disabled} onClick={() => onAnswer(item, 'yes')}>Yes</button>
                  <button type="button" className={`asset-range-button myinv-range-button ${styles.dialogButton}`}
                    disabled={disabled} onClick={() => onAnswer(item, 'no')}>No</button>
                </div>
              </div>
            )}
          </div>
        </li>
      ))}
    </ul>
  );
}

export function NotificationsDialog({ onClose, onViewed }: { onClose: () => void; onViewed: (viewedThrough: number) => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const request = useRef<AbortController | null>(null);
  const inFlight = useRef(false);
  const [page, setPage] = useState<AgentNotificationPage | null>(null);
  const [busy, setBusy] = useState(true);
  const [retry, setRetry] = useState(0);
  const [error, setError] = useState('');
  const [status, setStatus] = useState('');

  useEffect(() => {
    const node = dialog.current;
    if (node && !node.open) node.showModal();
    return () => {
      if (node?.open) node.close();
    };
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    request.current = controller;
    inFlight.current = true;
    setBusy(true);
    setError('');
    void fetchNotifications(controller.signal)
      .then((result) => {
        if (controller.signal.aborted) return;
        setPage(result);
        onViewed(result.viewedThrough);
      })
      .catch(() => { if (!controller.signal.aborted) setError('Couldn’t load notifications.'); })
      .finally(() => {
        if (!controller.signal.aborted) {
          inFlight.current = false;
          setBusy(false);
        }
      });
    return () => controller.abort();
  }, [retry, onViewed]);

  async function loadOlder() {
    const signal = request.current?.signal;
    if (!page || !signal || signal.aborted || inFlight.current) return;
    inFlight.current = true;
    setBusy(true);
    setError('');
    try {
      const older = await fetchNotifications(signal, page.next);
      if (!signal.aborted) setPage((current) => {
        const byId = new Map(current?.notifications.map((item) => [item.id, item]));
        for (const item of older.notifications) byId.set(item.id, item);
        return { ...older, notifications: [...byId.values()].sort((a, b) => b.createdAt.localeCompare(a.createdAt)) };
      });
    } catch {
      if (!signal.aborted) setError('Couldn’t load older notifications. Try again.');
    } finally {
      if (!signal.aborted) {
        inFlight.current = false;
        setBusy(false);
      }
    }
  }

  async function answer(item: Extract<AgentNotification, { kind: 'suggestion' }>, selected: SuggestionAnswer) {
    const signal = request.current?.signal;
    if (!signal || signal.aborted || inFlight.current) return;
    inFlight.current = true;
    setBusy(true);
    setStatus('');
    setError('');
    try {
      const response = await fetch('/api/agent-notifications', {
        method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ postId: item.postId, replyId: item.replyId, answer: selected }), signal,
      });
      if (!response.ok && response.status !== 404) throw new Error('Can’t save response.');
      const recorded = response.ok ? (await response.json() as { answer: SuggestionAnswer }).answer : null;
      if (signal.aborted) return;
      setPage((current) => current && ({ ...current, notifications: current.notifications.filter(({ id }) => id !== item.id) }));
      setStatus(recorded === 'yes' ? 'Agreement recorded.' : recorded === 'no' ? 'Suggestion dismissed.' : 'This suggestion is no longer available.');
    } catch {
      if (!signal.aborted) setError('Couldn’t save your response. Try again.');
    } finally {
      if (!signal.aborted) {
        inFlight.current = false;
        setBusy(false);
      }
    }
  }

  const hasOlder = Boolean(page?.next.threads || page?.next.responses);
  return (
    <dialog
      ref={dialog}
      className={`blood-overlay-card ${styles.dialog}`}
      aria-labelledby="notifications-title"
      onCancel={(event) => {
        event.preventDefault();
        onClose();
      }}
    >
      <div className={styles.dialogContent}>
        <h2 id="notifications-title">Notifications</h2>
        {page?.notifications.length ? (
          <NotificationCards notifications={page.notifications} disabled={busy} onClose={onClose} onAnswer={answer} />
        ) : page && <p>{hasOlder ? 'No notifications in this batch.' : 'No notifications yet.'}</p>}
        {busy && !page && <p role="status">Loading notifications…</p>}
        {status && <p role="status">{status}</p>}
        {error && <p role="alert">{error}</p>}
        {hasOlder && <button type="button" className={styles.dismiss} onClick={loadOlder} disabled={busy}>Older notifications</button>}
        {!page && error && <button type="button" className={styles.dismiss} onClick={() => setRetry((value) => value + 1)} disabled={busy}>Try again</button>}
        <button type="button" className={`asset-range-button myinv-range-button ${styles.dialogButton}`} onClick={onClose}>
          Close
        </button>
      </div>
    </dialog>
  );
}

export default function SignedInHome({ slideIn }: { slideIn: boolean }) {
  const [connection, setConnection] = useState<{ status: ConnectionStatus; configured: boolean } | null>(null);
  const [dismissed, setDismissed] = useState(false);
  const [notice, setNotice] = useState('');
  const [accountHref, setAccountHref] = useState('/');
  const [feedExpanded, setFeedExpanded] = useState(false);
  const [notificationsOpen, setNotificationsOpen] = useState(false);
  const { unreadCount, onInboxViewed } = useAgentNotificationBadge(notificationsOpen);
  const connectionReturn = useRef<string | null | undefined>(undefined);

  useEffect(() => {
    if (connectionReturn.current === undefined) {
      const url = new URL(window.location.href);
      connectionReturn.current = url.searchParams.get('investmentConnection');
      if (connectionReturn.current !== null) {
        setNotice(connectionMessage(connectionReturn.current));
        url.searchParams.delete('investmentConnection');
        window.history.replaceState(window.history.state, '', `${url.pathname}${url.search}${url.hash}`);
      }
    }
    const result = connectionReturn.current;
    try {
      setDismissed(result === 'pending' || result === 'abandoned' || result === 'busy' ||
        sessionStorage.getItem(DISMISSED_KEY) === '1');
    } catch {
      // An unavailable storage API should not prevent a connection.
    }
    const controller = new AbortController();
    void fetch('/api/agent-profile/bootstrap', {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json' },
      body: '{}',
      signal: controller.signal,
    })
      .then(async (response) => {
        if (!response.ok || controller.signal.aborted) return;
        const data = await response.json().catch(() => null);
        const handle = typeof data?.handle === 'string' ? data.handle.trim() : '';
        if (handle && !controller.signal.aborted) setAccountHref(`/${encodeURIComponent(handle)}`);
      })
      .catch(() => undefined);
    void fetch('/api/investment-connections', {
      credentials: 'same-origin',
      cache: 'no-store',
      signal: controller.signal,
    })
      .then(async (response) => {
        if (!response.ok) return;
        const data = await response.json();
        if (!controller.signal.aborted && typeof data.configured === 'boolean' &&
          ['disconnected', 'pending', 'connected', 'error'].includes(data.status)) {
          setConnection({ status: data.status, configured: data.configured });
        }
      })
      .catch(() => {
        // The signed-in feed is still usable if connection status can't be fetched.
      });
    return () => controller.abort();
  }, []);

  const deferConnection = () => {
    setDismissed(true);
    try {
      sessionStorage.setItem(DISMISSED_KEY, '1');
    } catch {
      // Keep the in-memory dismissal for this visit.
    }
  };

  return (
    <>
      <div className={`home-header-inner${slideIn ? ' page-slide-down' : ''}`}>
        <Image src="/images/Arells-Logo-Ebony.png" alt="Arells" width={70} height={23} id="word-logoo" priority unoptimized />
      </div>
      <div className={`home-slogan-layer${slideIn ? ' page-slide-down' : ''}`}>
        <div id="descriptioner-wrapper">
          <p id="descriptioner" className="home-slogan-text" style={{ letterSpacing: '0px', marginLeft: '0px' }}>
            helps investments never die
          </p>
        </div>
      </div>
      {notice && <p className={styles.notice} role="status">{notice}</p>}

      <div
        className={`${styles.feedLayout}${feedExpanded ? ` ${styles.isExpanded}` : ''} home-section-width page-slide-down page-slide-down--no-opacity`}
      >
        <LiveAgentFeed
          publicHome
          onLoadStateChange={(loadState) => {
            if (loadState === 'ready') setFeedExpanded(true);
          }}
        />
      </div>

      <div className={`home-assets-about-wrap${slideIn ? ' page-slide-in' : ''}`}>
        <AboutButton />
      </div>
      <nav className={styles.bottomActions} aria-label="Account shortcuts">
        <Link className={`${styles.iconButton} ${styles.accountButton}`} href={accountHref} aria-label="My account">
          <span className={styles.profileIcon} aria-hidden="true" />
        </Link>
        <button
          type="button"
          className={`${styles.iconButton} ${styles.notificationsButton}`}
          aria-label={unreadCount ? `Notifications (${unreadCount} unread)` : 'Notifications'}
          aria-haspopup="dialog"
          onClick={() => setNotificationsOpen(true)}
        >
          <span className={styles.notificationsIcon} aria-hidden="true" />
          {unreadCount > 0 && <span className={styles.unreadBadge} aria-hidden="true">{unreadCount}</span>}
        </button>
      </nav>
      {notificationsOpen && <NotificationsDialog onClose={() => setNotificationsOpen(false)} onViewed={onInboxViewed} />}
      {connection && connection.status !== 'connected' && !dismissed ? (
        <ConnectInvestmentDialog configured={connection.configured} onDismiss={deferConnection} />
      ) : null}
    </>
  );
}
