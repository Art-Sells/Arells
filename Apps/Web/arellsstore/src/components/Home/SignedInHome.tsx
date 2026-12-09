'use client';

import Link from 'next/link';
import { useEffect, useRef, useState } from 'react';
import { LiveAgentFeed } from './LiveAgentFeed';
import styles from './SignedInHome.module.css';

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

export default function SignedInHome({ slideIn }: { slideIn: boolean }) {
  const [connection, setConnection] = useState<{ status: ConnectionStatus; configured: boolean } | null>(null);
  const [dismissed, setDismissed] = useState(false);
  const [notice, setNotice] = useState('');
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
    }).catch(() => undefined);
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
      <header className={`${styles.header}${slideIn ? ' page-slide-down' : ''}`}>
        <span className={styles.mark} role="img" aria-label="Arells" />
        <h1 className={styles.slogan}>investments never die</h1>
      </header>
      {notice && <p className={styles.notice} role="status">{notice}</p>}

      <div className="home-asset-category-stack home-section-width">
        <div className="home-assets-wrapper home-asset-category-card shadow-border-wrap page-slide-down">
          <span className="shadow-border" aria-hidden="true" />
          <LiveAgentFeed publicHome />
        </div>
      </div>

      <div className={`home-assets-about-wrap${slideIn ? ' page-slide-in' : ''}`}>
        <Link className="myinv-about-button home-assets-about-button" href="/about">
          <span className="myinv-about-button-bg" aria-hidden="true" />
          <span className="myinv-about-button-text">about</span>
        </Link>
      </div>
      <div className={styles.accountRow}>
        <Link className={`asset-range-button myinv-range-button ${styles.accountButton}`} href="/my-account">
          VIEW MY ACCOUNT
        </Link>
      </div>
      {connection && connection.status !== 'connected' && !dismissed ? (
        <ConnectInvestmentDialog configured={connection.configured} onDismiss={deferConnection} />
      ) : null}
    </>
  );
}
