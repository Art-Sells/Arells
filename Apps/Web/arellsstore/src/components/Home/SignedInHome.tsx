'use client';

import Image from 'next/image';
import Link from 'next/link';
import { useEffect, useRef, useState, type MouseEvent } from 'react';
import type { AgentNotification, AgentNotificationPage, SuggestionAnswer } from '../../lib/agentNotifications';
import { displaySymbol } from '../../lib/publicPortfolio';
import AboutButton from '../AboutButton';
import { Avatar, LiveAgentFeed, NameLink, postAge } from './LiveAgentFeed';
import styles from './SignedInHome.module.css';
import { useAgentNotificationBadge } from './useAgentNotificationBadge';

/** Fired once signed-in Home has opened so ConnectInvestmentPrompt can show after sign-in. */
const HOME_OPENED_EVENT = 'arells:home-opened';

function connectionMessage(result: string | null): string {
  switch (result) {
    // Success opens ConnectInvestmentPrompt’s connected modal instead of a Home toast.
    case 'connected': return '';
    case 'pending': return 'Your brokerage is still syncing. You can check its status in My Account.';
    case 'abandoned': return 'No investment account was connected.';
    case 'busy': return 'Your connection is still being processed. Check My Account in a moment.';
    case 'expired': return 'The connection attempt expired. Please start again.';
    case 'error': return '';
    default: return '';
  }
}

/** Same page size as the server inbox (`agentNotifications.ts`) and feed-style load-more. */
const NOTIFICATION_PAGE_SIZE = 8;

const notificationDates = new Intl.DateTimeFormat('en', {
  month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC',
});

async function fetchNotifications(signal: AbortSignal, next?: AgentNotificationPage['next']) {
  const suffix = next ? `?${new URLSearchParams({ threads: next.threads ?? '-', responses: next.responses ?? '-' })}` : '';
  const response = await fetch(`/api/agent-notifications${suffix}`, { signal, cache: 'no-store', credentials: 'same-origin' });
  if (!response.ok) throw new Error('Can’t load notifications.');
  return response.json() as Promise<AgentNotificationPage>;
}

function notificationUnread(item: AgentNotification, seenThrough: number) {
  return Date.parse(item.createdAt) > seenThrough;
}

export function NotificationCards({ notifications, answers, seenThrough, disabled, onClose, onAnswer }: {
  notifications: AgentNotification[];
  answers: Readonly<Record<string, SuggestionAnswer>>;
  seenThrough: number;
  disabled: boolean;
  onClose: () => void;
  onAnswer: (item: Extract<AgentNotification, { kind: 'suggestion' }>, answer: SuggestionAnswer) => void;
}) {
  return (
    <ul className={styles.notificationList} aria-label="Agent decisions and responses">
      {notifications.map((item) => {
        const answer = answers[item.id];
        const answeredLabel = answer === 'yes' ? 'Agreed' : answer === 'no' ? 'Disagreed' : null;
        // Answering Yes/No marks this card read — drop the unread tint.
        const unread = !answer && notificationUnread(item, seenThrough);
        const decision = <>{item.action} <strong>{displaySymbol(item.symbol)}</strong></>;
        return (
          <li key={item.id} className={`${styles.notification}${unread ? ` ${styles.notificationUnread}` : ''}`}>
            <div className={styles.notificationMain}>
              <Avatar key={item.avatarUrl} author={item} size={48} onClick={onClose} missing="profile" />
              <div className={styles.notificationContent}>
                <div className={styles.notificationHeader}>
                  <strong><NameLink author={item} onClick={onClose} /></strong>
                  <time
                    className={styles.notificationAge}
                    dateTime={item.createdAt}
                    title={notificationDates.format(new Date(item.createdAt))}
                  >
                    {postAge(item.createdAt)}
                  </time>
                </div>
                <p>
                  {item.kind === 'suggestion'
                    ? <>said {decision} is how they helped their investments never die.</>
                    : item.answer === 'yes'
                      ? <>agreed with your decision to {decision}.</>
                      : <>disagreed with your decision to {decision}.</>}
                </p>
              </div>
            </div>
            {item.kind === 'suggestion' && (
              answeredLabel ? (
                <div className={styles.notificationQuestion}>
                  <button
                    type="button"
                    className={`asset-range-button myinv-range-button ${styles.notificationActionButton} ${styles.notificationAgreed}`}
                    disabled
                    aria-label={answeredLabel}
                  >
                    {answeredLabel}
                  </button>
                </div>
              ) : (
                <div className={styles.notificationQuestion}>
                  <p>Do you agree?</p>
                  <div className={styles.notificationActions} role="group" aria-label={`Do you agree with ${item.name}’s decision to ${item.action} ${displaySymbol(item.symbol)}?`}>
                    <button type="button" className={`asset-range-button myinv-range-button ${styles.notificationActionButton}`}
                      disabled={disabled} onClick={() => onAnswer(item, 'yes')}>Yes</button>
                    <button type="button" className={`asset-range-button myinv-range-button ${styles.notificationActionButton}`}
                      disabled={disabled} onClick={() => onAnswer(item, 'no')}>No</button>
                  </div>
                </div>
              )
            )}
          </li>
        );
      })}
    </ul>
  );
}

export function NotificationsDialog({ onClose, onViewed }: { onClose: () => void; onViewed: (viewedThrough: number) => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const scrollEnd = useRef<HTMLDivElement>(null);
  const request = useRef<AbortController | null>(null);
  const inFlight = useRef(false);
  const [page, setPage] = useState<AgentNotificationPage | null>(null);
  const [busy, setBusy] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [retry, setRetry] = useState(0);
  const [error, setError] = useState('');
  const [status, setStatus] = useState('');
  const [answers, setAnswers] = useState<Readonly<Record<string, SuggestionAnswer>>>({});
  const [visibleCount, setVisibleCount] = useState(NOTIFICATION_PAGE_SIZE);
  const [seenThrough, setSeenThrough] = useState(0);
  const [listExpanded, setListExpanded] = useState(false);
  const [listFadedIn, setListFadedIn] = useState(false);
  const [mountLoader, setMountLoader] = useState(true);
  const [mountLoaderFading, setMountLoaderFading] = useState(false);
  const initialLoading = busy && !page;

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
    setListExpanded(false);
    setListFadedIn(false);
    setMountLoader(true);
    setMountLoaderFading(false);
    setError('');
    setVisibleCount(NOTIFICATION_PAGE_SIZE);
    void fetchNotifications(controller.signal)
      .then((result) => {
        if (controller.signal.aborted) return;
        // Keep the pre-open watermark for this session so unread cards stay tinted while you read them.
        setSeenThrough(Number.isSafeInteger(result.seenThrough) ? result.seenThrough : 0);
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

  // Keep the mount circle painted after load so it can fade out instead of popping off.
  useEffect(() => {
    if (initialLoading) {
      setMountLoader(true);
      setMountLoaderFading(false);
      return;
    }
    if (!mountLoader || mountLoaderFading) return;
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
      setMountLoader(false);
      return;
    }
    let inner = 0;
    const outer = window.requestAnimationFrame(() => {
      inner = window.requestAnimationFrame(() => setMountLoaderFading(true));
    });
    return () => {
      window.cancelAnimationFrame(outer);
      window.cancelAnimationFrame(inner);
    };
  }, [initialLoading, mountLoader, mountLoaderFading]);

  async function loadOlder() {
    const signal = request.current?.signal;
    if (!page || !signal || signal.aborted || inFlight.current) return;
    inFlight.current = true;
    setLoadingMore(true);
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
        setLoadingMore(false);
      }
    }
  }

  async function answer(item: Extract<AgentNotification, { kind: 'suggestion' }>, selected: SuggestionAnswer) {
    const signal = request.current?.signal;
    if (!signal || signal.aborted || inFlight.current || answers[item.id]) return;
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
      if (signal.aborted) return;
      if (response.ok) {
        setAnswers((current) => ({ ...current, [item.id]: selected }));
        return;
      }
      setStatus('This decision is no longer available.');
      setPage((current) => current && ({ ...current, notifications: current.notifications.filter(({ id }) => id !== item.id) }));
    } catch {
      if (!signal.aborted) setError('Couldn’t save your response. Try again.');
    } finally {
      if (!signal.aborted) {
        inFlight.current = false;
        setBusy(false);
      }
    }
  }

  const loaded = page ? page.notifications : [];
  const notifications = loaded.slice(0, visibleCount);
  const showListBody = !initialLoading && notifications.length > 0;
  const showEmpty = Boolean(page) && !initialLoading && notifications.length === 0;
  const showShell = mountLoader || showListBody || showEmpty;
  const hasMoreLoaded = visibleCount < loaded.length;
  const hasOlder = Boolean(page?.next.threads || page?.next.responses);
  const canLoadMore = hasMoreLoaded || hasOlder;
  const loadMoreRef = useRef<() => void>(() => {});
  loadMoreRef.current = () => {
    if (busy || loadingMore || inFlight.current) return;
    if (hasMoreLoaded) {
      setVisibleCount((count) => count + NOTIFICATION_PAGE_SIZE);
      return;
    }
    if (!hasOlder) return;
    void loadOlder().then(() => {
      setVisibleCount((count) => count + NOTIFICATION_PAGE_SIZE);
    });
  };

  // Keep the short shell painted before the height-down so expand doesn’t start on first paint.
  useEffect(() => {
    if (initialLoading || !page || (!showListBody && !showEmpty)) {
      setListExpanded(false);
      setListFadedIn(false);
      return;
    }
    const t = showListBody ? window.setTimeout(() => setListExpanded(true), 400) : 0;
    let inner = 0;
    const outer = window.requestAnimationFrame(() => {
      inner = window.requestAnimationFrame(() => setListFadedIn(true));
    });
    return () => {
      window.clearTimeout(t);
      window.cancelAnimationFrame(outer);
      window.cancelAnimationFrame(inner);
    };
  }, [initialLoading, page, showListBody, showEmpty]);

  // Feed-style infinite scroll: reveal the next page, then fetch older when the list is exhausted.
  useEffect(() => {
    const target = scrollEnd.current;
    const root = listRef.current;
    if (!target || !root || !canLoadMore || busy || loadingMore) return;
    const observer = new IntersectionObserver((entries) => {
      if (entries.some((entry) => entry.isIntersecting)) loadMoreRef.current();
    }, { root, rootMargin: '120px 0px' });
    observer.observe(target);
    return () => observer.disconnect();
  }, [canLoadMore, busy, loadingMore, notifications.length]);

  const pressedBackdrop = useRef(false);

  function dismiss() {
    const node = dialog.current;
    if (!node?.open || node.dataset.closing !== undefined) return;
    // Reduced motion turns the fade off, so no animationend would ever finish dismiss.
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
      node.close();
      onClose();
      return;
    }
    node.dataset.closing = '';
  }

  /** Clicks on the transparent scrollport hit <dialog>; clicks on the card hit `.dialogContent`. */
  function outsideDialog(event: MouseEvent<HTMLDialogElement>) {
    return event.target === event.currentTarget;
  }

  return (
    <dialog
      ref={dialog}
      className={styles.dialog}
      aria-labelledby="notifications-title"
      onCancel={(event) => {
        event.preventDefault();
        dismiss();
      }}
      onPointerDown={(event) => { pressedBackdrop.current = outsideDialog(event); }}
      onClick={(event) => {
        if (pressedBackdrop.current && outsideDialog(event)) dismiss();
        pressedBackdrop.current = false;
      }}
      onAnimationEnd={(event) => {
        if (event.target !== event.currentTarget || event.currentTarget.dataset.closing === undefined) return;
        event.currentTarget.close();
        onClose();
      }}
      onClose={(event) => { delete event.currentTarget.dataset.closing; }}
    >
      <div className={styles.dialogContent}>
        <h2 id="notifications-title">Notifications</h2>
        {showShell && (
          <div
            ref={listRef}
            className={`${styles.notificationScroll}${listExpanded ? ` ${styles.isExpanded}` : ''}${showEmpty ? ` ${styles.isEmpty}` : ''}`}
            aria-busy={initialLoading || mountLoaderFading || undefined}
          >
            {mountLoader && (
              <div
                className={`${styles.notificationLoader} ${styles.mountLoader}${mountLoaderFading ? ` ${styles.mountLoaderFadeOut}` : ''}`}
                role="status"
                aria-label="Loading notifications"
                aria-hidden={mountLoaderFading || undefined}
                onTransitionEnd={(event) => {
                  if (event.propertyName !== 'opacity' || !mountLoaderFading) return;
                  setMountLoader(false);
                  setMountLoaderFading(false);
                }}
              >
                <span className={styles.notificationLoaderRing} aria-hidden="true" />
              </div>
            )}
            {showListBody && (
              <div className={`${styles.listFade}${listFadedIn ? ` ${styles.listFadeVisible}` : ''}`}>
                <NotificationCards notifications={notifications} answers={answers} seenThrough={seenThrough} disabled={busy} onClose={dismiss} onAnswer={answer} />
                {loadingMore && (
                  <div className={styles.notificationLoader} role="status" aria-label="Loading more notifications">
                    <span className={styles.notificationLoaderRing} aria-hidden="true" />
                  </div>
                )}
                {canLoadMore && <div ref={scrollEnd} className={styles.notificationScrollEnd} aria-hidden="true" />}
              </div>
            )}
            {showEmpty && (
              <div className={`${styles.listFade}${listFadedIn ? ` ${styles.listFadeVisible}` : ''}`} role="status">
                <p>{hasOlder ? 'No notifications in this batch.' : 'No notifications yet.'}</p>
              </div>
            )}
          </div>
        )}
        {status && <p role="status">{status}</p>}
        {error && <p role="alert">{error}</p>}
        {!page && error && <button type="button" className={styles.dismiss} onClick={() => setRetry((value) => value + 1)} disabled={busy}>Try again</button>}
        <button type="button" className={`asset-range-button myinv-range-button ${styles.dialogButton}`} onClick={dismiss}>
          Close
        </button>
      </div>
    </dialog>
  );
}

export default function SignedInHome({ slideIn }: { slideIn: boolean }) {
  const [notice, setNotice] = useState('');
  const [accountHref, setAccountHref] = useState('/');
  const [feedExpanded, setFeedExpanded] = useState(false);
  const [feedReady, setFeedReady] = useState(false);
  const [notificationsOpen, setNotificationsOpen] = useState(false);
  const { unreadCount, onInboxViewed } = useAgentNotificationBadge(notificationsOpen);
  const connectionReturn = useRef<string | null | undefined>(undefined);

  // Keep the short shell painted before the 5s height-down so expand doesn’t start on first paint.
  useEffect(() => {
    if (!feedReady || !slideIn) return;
    const t = window.setTimeout(() => setFeedExpanded(true), 400);
    return () => window.clearTimeout(t);
  }, [feedReady, slideIn]);

  // Let the connect prompt wait until Home has actually opened (not during sign-in).
  useEffect(() => {
    if (!slideIn) return;
    const t = window.setTimeout(() => {
      window.dispatchEvent(new Event(HOME_OPENED_EVENT));
    }, 500);
    return () => window.clearTimeout(t);
  }, [slideIn]);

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
        const handle = typeof data?.handle === 'string' ? data.handle.trim().toLowerCase() : '';
        // Never route My account to a public roster agent (market-*), even if a stale API returns one.
        if (!handle || handle.startsWith('market-') || controller.signal.aborted) return;
        setAccountHref(`/${encodeURIComponent(handle)}`);
      })
      .catch(() => undefined);
    return () => controller.abort();
  }, []);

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
        className={`${styles.feedLayout}${feedExpanded ? ` ${styles.isExpanded}` : ''}${slideIn ? ' page-slide-down' : ''} home-section-width`}
      >
        <LiveAgentFeed
          publicHome
          onLoadStateChange={(loadState) => {
            if (loadState === 'ready') setFeedReady(true);
          }}
        />
      </div>

      <div className={`home-assets-about-wrap${slideIn ? ' page-slide-in' : ''}`}>
        <AboutButton />
      </div>
      <nav
        className={`${styles.bottomActions}${slideIn ? ' page-slide-in' : ''}`}
        aria-label="Account shortcuts"
      >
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
    </>
  );
}
