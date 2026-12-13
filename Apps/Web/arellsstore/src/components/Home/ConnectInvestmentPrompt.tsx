'use client';

import { usePathname } from 'next/navigation';
import { useEffect, useRef, useState } from 'react';
import { useUser } from '../../context/UserContext';
import { useGuestPreview } from '../../hooks/useGuestPreview';
import styles from './ConnectInvestmentPrompt.module.css';

// Older builds deferred the prompt for the whole tab; clear that so it shows again.
const LEGACY_DISMISSED_KEY = 'arells:investment-connection-deferred';

type ConnectionStatus = 'disconnected' | 'pending' | 'connected' | 'error';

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
  const [message, setMessage] = useState('');
  const [messageOpen, setMessageOpen] = useState(false);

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

  function connectionError(text: string) {
    return /currently unavailable/i.test(text) ? 'Coming soon' : text;
  }

  function dismiss() {
    const node = dialog.current;
    if (connecting || !node?.open || node.dataset.closing !== undefined) return;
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
    setConnecting(true);
    setError('');
    if (!configured) {
      setError('Coming soon');
      setConnecting(false);
      return;
    }
    try {
      const response = await fetch('/api/investment-connections', {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'start' }),
      });
      const data = await response.json();
      if (!response.ok || typeof data.url !== 'string') {
        throw new Error(connectionError(
          typeof data?.error === 'string' ? data.error : 'Unable to start connection.',
        ));
      }
      const url = new URL(data.url);
      if (url.protocol !== 'https:') throw new Error('Invalid connection URL.');
      window.location.assign(url.href);
    } catch (problem) {
      const failed = problem instanceof Error ? problem.message : 'Couldn’t open the connection portal. Try again, or connect later in My Account.';
      setError(connectionError(failed));
      setConnecting(false);
    }
  }

  return (
    <dialog
      ref={dialog}
      className={styles.dialog}
      tabIndex={-1}
      aria-labelledby="investment-connection-title"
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
      <div className={styles.dialogContent}>
        <p id="investment-connection-title" className={styles.intro}>
          Connect your investment accounts so<br />
          Agents can help your Agent<br />
          save your investments.
        </p>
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
        <button
          type="button"
          disabled={connecting}
          aria-busy={connecting}
          onClick={() => void connect()}
          className={styles.connect}
        >
          {connecting ? 'Opening connection…' : 'Connect Investment Accounts'}
        </button>
        <button type="button" className={styles.dismiss} onClick={dismiss} disabled={connecting}>
          <span className={styles.dismissLabel}>Not Now</span>
        </button>
      </div>
    </dialog>
  );
}

/** Opens on every signed-in page until brokerage is connected. Not Now only hides it until the next navigation. */
const CONNECT_PROMPT_ENABLED = false;

export default function ConnectInvestmentPrompt() {
  const { email, authSessionLoading } = useUser();
  const guestPreview = useGuestPreview();
  const pathname = usePathname();
  const [connection, setConnection] = useState<{ status: ConnectionStatus; configured: boolean } | null>(null);
  const [dismissed, setDismissed] = useState(false);
  const pathHandled = useRef<string | null>(null);

  useEffect(() => {
    try {
      sessionStorage.removeItem(LEGACY_DISMISSED_KEY);
    } catch {
      // Storage may be unavailable.
    }
  }, []);

  useEffect(() => {
    if (authSessionLoading) return;
    if (!email) {
      setConnection(null);
      setDismissed(false);
      pathHandled.current = null;
      return;
    }
    if (guestPreview) {
      setConnection(null);
      return;
    }

    // Re-open on each route when still disconnected. Portal-return query only suppresses that landing.
    if (pathHandled.current !== pathname) {
      pathHandled.current = pathname;
      try {
        const result = new URL(window.location.href).searchParams.get('investmentConnection');
        setDismissed(result === 'pending' || result === 'abandoned' || result === 'busy');
      } catch {
        setDismissed(false);
      }
    }

    const controller = new AbortController();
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
        // The signed-in pages stay usable if connection status can't be fetched.
      });
    return () => controller.abort();
  }, [authSessionLoading, email, guestPreview, pathname]);

  if (
    !CONNECT_PROMPT_ENABLED
    || !email
    || authSessionLoading
    || guestPreview
    || !connection
    || connection.status === 'connected'
    || dismissed
  ) {
    return null;
  }

  return <ConnectInvestmentDialog configured={connection.configured} onDismiss={() => setDismissed(true)} />;
}
