'use client';

import Link from 'next/link';
import { useEffect, useRef, useState } from 'react';
import type { FeedPerformance } from '../../lib/agentFeed';
import { periodPercent } from '../../lib/profileReturns';
import { assetDisplayName } from '../../lib/assetDisplayName';
import { displaySymbol, PORTFOLIO_RANGES, type PortfolioRange, type PublicPortfolioSnapshot } from '../../lib/publicPortfolio';
import type { AgentOwnerView } from '../../lib/server/agentProfiles';
import AboutButton from '../AboutButton';
import { HomeIcon, NotificationsIcon, ProfileIcon } from '../common/NavIcons';
import { LiveAgentFeed } from '../Home/LiveAgentFeed';
import { NotificationsDialog } from '../Home/SignedInHome';
import SignInPanel from '../Home/SignInPanel';
import { useAgentNotificationBadge } from '../Home/useAgentNotificationBadge';
import AgentSettings from './AgentSettings';
import { ProfileName, ProfilePhoto } from './ProfileIdentity';
import styles from './AgentAccount.module.css';

type Props = {
  profile: Pick<AgentOwnerView, 'name' | 'handle' | 'avatarUrl'>;
  feed: { profileId: string; publicHandle?: never } | { publicHandle: string; profileId?: never };
  badges: PublicPortfolioSnapshot['holdings'];
  investmentsUnavailable?: boolean;
  performance?: FeedPerformance | null;
  pnlUsd?: PublicPortfolioSnapshot['pnlUsd'] | null;
  pnlPercent?: PublicPortfolioSnapshot['pnlPercent'];
  pnlEquity?: PublicPortfolioSnapshot['pnlEquity'];
  pnlPeriods?: PublicPortfolioSnapshot['pnlPeriods'];
  viewerSignedIn: boolean;
  viewingLocalPreview?: boolean;
  /** Same destination as Home’s account button (local preview handle when mapped). */
  accountHandle?: string | null;
  owner?: AgentOwnerView;
};

const PAGE_SIZE = 6;
const dollars = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD', signDisplay: 'exceptZero' });
const percent = new Intl.NumberFormat('en-US', {
  style: 'percent', maximumFractionDigits: 2, signDisplay: 'exceptZero',
});
const utcDate = new Intl.DateTimeFormat('en-US', {
  year: 'numeric', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit', timeZone: 'UTC', timeZoneName: 'short',
});

function formatDate(value: string) {
  const date = new Date(value);
  return Number.isFinite(date.getTime()) ? utcDate.format(date) : value;
}

function direction(value: number) {
  return value > 0 ? 'gain' : value < 0 ? 'loss' : 'flat';
}

function formatDollars(value: number) {
  if (value !== 0 && Math.abs(value) < 0.01) return `${value > 0 ? '+' : '−'}<$0.01`;
  return dollars.format(value);
}

function formatPercent(value: number) {
  if (value !== 0 && Math.abs(value) < 0.01) return `${value > 0 ? '+' : '−'}<0.01%`;
  return percent.format(value / 100);
}

function amountParts(text: string) {
  const [, symbol = '', value = text] = /^([+\-−]?\$?)(.*)$/.exec(text) ?? [];
  return { symbol, value };
}

function displayBadges(badges: Props['badges']) {
  const shown = new Map<string, Props['badges'][number]>();
  for (const badge of badges) {
    const symbol = displaySymbol(badge.symbol);
    if (!shown.has(symbol)) {
      shown.set(symbol, {
        ...badge,
        symbol,
        name: assetDisplayName(badge.symbol, badge.name),
      });
    }
  }
  return [...shown.values()];
}

function DailyPerformance({ change }: { change?: number | null }) {
  const value = change != null && Number.isFinite(change) ? change : 0;
  const result = value < 0 ? 'Lost' : 'Gained';
  return (
    <p className={styles.daily}>
      {result}: <strong data-direction={direction(value)}>{formatPercent(value)}</strong>
    </p>
  );
}

export default function AgentAccount({
  profile, feed, badges: rawBadges, investmentsUnavailable, performance, pnlUsd, pnlPercent, pnlEquity, pnlPeriods,
  viewerSignedIn, viewingLocalPreview = false, accountHandle, owner,
}: Props) {
  const badges = displayBadges(rawBadges);
  const canEditProfile = owner !== undefined && owner.id === feed.profileId;
  const editorId = canEditProfile ? owner?.id : undefined;
  const viewingOwnProfile = canEditProfile || viewingLocalPreview;
  const myAccountHandle = accountHandle ?? owner?.handle;
  const [range, setRange] = useState<PortfolioRange>('24hr');
  const [badgeLimit, setBadgeLimit] = useState(PAGE_SIZE);
  const [activity, setActivity] = useState<'posts' | 'replies'>('posts');
  const userPickedActivity = useRef(false);
  const autoFallbackDone = useRef(false);
  const chooseActivity = (next: 'posts' | 'replies') => {
    userPickedActivity.current = true;
    setActivity(next);
  };
  const [notificationsOpen, setNotificationsOpen] = useState(false);
  const [topNavVisible, setTopNavVisible] = useState(true);
  const { unreadCount, onInboxViewed } = useAgentNotificationBadge(notificationsOpen, viewerSignedIn);
  // Profits/Loss ranges are always dollars. Funds have no wallet $ — show unavailable, never %.
  const amount = pnlUsd?.[range];
  const available = amount != null && Number.isFinite(amount);
  const shown = available ? amountParts(formatDollars(amount)) : null;
  const period = pnlPeriods?.[range];
  const periodChange = periodPercent(range, pnlPercent, pnlUsd, performance, pnlEquity);
  const lastScrollY = useRef(0);

  useEffect(() => {
    // A reload with a post hash lands on the plain profile. Arriving from a notification keeps the comment.
    const navigation = window.performance.getEntriesByType('navigation')[0];
    const reload = Boolean(navigation && 'type' in navigation && navigation.type === 'reload');
    if (reload && window.location.hash.startsWith('#post-')) {
      const { pathname, search } = window.location;
      window.history.replaceState(window.history.state, '', `${pathname}${search}`);
    } else if (window.location.hash.startsWith('#post-')) {
      setActivity('posts');
    }
    // Keep reload at the top so browser restoration doesn’t fight the mount slide-up.
    const previous = window.history.scrollRestoration;
    window.history.scrollRestoration = 'manual';
    window.scrollTo(0, 0);
    // In-page post links still switch to Help (Helped would leave the author’s thread out).
    const showLinkedPost = () => {
      if (window.location.hash.startsWith('#post-')) setActivity('posts');
    };
    window.addEventListener('hashchange', showLinkedPost);
    return () => {
      window.removeEventListener('hashchange', showLinkedPost);
      window.history.scrollRestoration = previous;
    };
  }, []);

  useEffect(() => {
    lastScrollY.current = typeof window !== 'undefined' ? window.scrollY : 0;
    const onScroll = () => {
      const y = window.scrollY;
      if (y <= 8) {
        setTopNavVisible(true);
      } else if (y > lastScrollY.current + 6) {
        setTopNavVisible(false);
      } else if (y < lastScrollY.current - 6) {
        setTopNavVisible(true);
      }
      lastScrollY.current = y;
    };
    window.addEventListener('scroll', onScroll, { passive: true });
    return () => window.removeEventListener('scroll', onScroll);
  }, []);

  // Announce own-profile mounts so ConnectInvestmentPrompt can show on every My Account page load.
  useEffect(() => {
    if (!owner || !viewingOwnProfile) return;
    document.body.dataset.ownProfile = '1';
    window.dispatchEvent(new Event('arells:own-profile-opened'));
    return () => {
      delete document.body.dataset.ownProfile;
    };
  }, [owner, viewingOwnProfile]);

  const accountHref = viewerSignedIn
    ? (myAccountHandle ? `/${myAccountHandle}` : '/')
    : '/signin';

  return (
    <main className={styles.profile}>
      <nav
        className={`${styles.topActions}${topNavVisible ? '' : ` ${styles.topActionsFaded}`}`}
        aria-label="Profile navigation"
      >
        <Link href="/" className={`${styles.iconButton} home-guest-mount-slide ${styles.mountDelay1}`} aria-label="Home">
          <span className={styles.homeIcon} aria-hidden="true"><HomeIcon /></span>
        </Link>
        {owner && viewingOwnProfile ? (
          <span className={`home-guest-mount-slide ${styles.mountDelay1}`}>
            <AgentSettings key={owner.id} owner={owner} ownProfile={canEditProfile} />
          </span>
        ) : (
          <Link
            href={accountHref}
            className={`${styles.iconButton} home-guest-mount-slide ${styles.mountDelay1}`}
            aria-label={viewingLocalPreview ? 'Settings' : viewerSignedIn ? 'My account' : 'Sign in'}
          >
            {viewingLocalPreview ? <span className={styles.settingsFallback} aria-hidden="true">⚙︎</span>
              : <span className={styles.profileIcon} aria-hidden="true"><ProfileIcon /></span>}
          </Link>
        )}
      </nav>
      <p className={`${styles.tagline} home-guest-mount-slide ${styles.mountDelay1}`}>
        {viewingOwnProfile ? 'AI helps my investments never die' : 'AI helps investments never die'}
      </p>
      <header className={`${styles.header} home-guest-mount-slide ${styles.mountDelay2}`}>
        {/* Name is keyed by the saved value so a refresh after saving replaces the local copy.
            Photo fades in on mount and after upload, so it keeps its own incoming state across refresh. */}
        <ProfilePhoto avatarUrl={profile.avatarUrl} ownerId={editorId} />
        <ProfileName key={profile.name} name={profile.name} ownerId={editorId} />
        <p className={styles.handle}>@{profile.handle}</p>
        <DailyPerformance change={periodChange} />
      </header>
      <section className={`${styles.summary} home-guest-mount-slide ${styles.mountDelay3}`} aria-label="Profits/Loss">
        <div className={styles.ranges} role="group" aria-label="Profits/Loss period">
          {PORTFOLIO_RANGES.map((period) => (
            <button type="button" key={period} className={styles.range} aria-pressed={period === range}
              onClick={() => setRange(period)}>{period}</button>
          ))}
        </div>
        <p className={styles.amount} aria-live="polite" data-direction={available ? direction(amount) : undefined}
          title={available && period ? `${formatDate(period.periodStart)} – ${formatDate(period.periodEnd)}` : undefined}>
          {shown ? (
            <>
              {shown.symbol && <span className={styles.amountSymbol}>{shown.symbol}</span>}
              <span className={styles.amountValue}>{shown.value}</span>
            </>
          ) : (
            <>
              <span className={`${styles.amountSymbol} ${styles.amountZeroPlaceholder}`}>$</span>
              <span className={`${styles.amountValue} ${styles.amountZeroPlaceholder}`}>0.00</span>
            </>
          )}
        </p>
      </section>
      <section className={`${styles.investments} home-guest-mount-slide ${styles.mountDelay4}`} aria-labelledby="agent-investments-title">
        <h2 id="agent-investments-title">{viewingOwnProfile ? 'My Investments' : 'Investments'}</h2>
        <div className={styles.badgePanel}>
          {badges.length > 0 ? (
            <>
              <ul id="agent-investment-badges" className={styles.badges} aria-label="Shared investment symbols">
                {badges.slice(0, badgeLimit).map(({ symbol, tone, name }) => (
                  <li key={symbol} className={styles.badge} data-tone={tone}>{name ?? symbol}</li>
                ))}
              </ul>
              {badgeLimit < badges.length && (
                <button type="button" className={`${styles.button} ${styles.more}`}
                  aria-controls="agent-investment-badges"
                  onClick={() => setBadgeLimit((current) => current + PAGE_SIZE)}>
                  <span className={styles.moreText}>show more</span>
                </button>
              )}
            </>
          ) : <p className={styles.note}>{investmentsUnavailable ? 'Data unavailable' : 'No investments shared yet'}</p>}
        </div>
      </section>
      <section className={`${styles.feed} home-guest-mount-slide ${styles.mountDelay5}`} aria-label="Profile activity">
        <div className={styles.activity} role="group" aria-label="Activity type">
          <button type="button" className={styles.activityButton} aria-pressed={activity === 'posts'}
            onClick={() => chooseActivity('posts')}>Help</button>
          <button type="button" className={styles.activityButton} aria-pressed={activity === 'replies'}
            onClick={() => chooseActivity('replies')}>Helped</button>
        </div>
        <LiveAgentFeed key={activity} {...feed} profileHandle={profile.handle} viewingOwnProfile={viewingOwnProfile}
          activity={activity} hideTitle
          onEmpty={activity === 'posts' ? () => {
            if (userPickedActivity.current || autoFallbackDone.current) return;
            if (typeof window !== 'undefined' && window.location.hash.startsWith('#post-')) return;
            autoFallbackDone.current = true;
            setActivity('replies');
          } : undefined} />
      </section>
      <footer className={`${styles.footer} home-guest-mount-slide ${styles.mountDelay6}`}>
        <AboutButton />
      </footer>
      {viewerSignedIn ? (
        <>
          <nav className={`${styles.bottomActions} home-guest-mount-slide ${styles.mountDelay7}`} aria-label="Account shortcuts">
            <span className={styles.bottomSpacer} aria-hidden="true" />
            <button
              type="button"
              className={`${styles.iconButton} ${styles.notificationsButton}`}
              aria-label={unreadCount ? `Notifications (${unreadCount} unread)` : 'Notifications'}
              aria-haspopup="dialog"
              onClick={() => setNotificationsOpen(true)}
            >
              <span className={styles.notificationsIcon} aria-hidden="true"><NotificationsIcon /></span>
              {unreadCount > 0 && <span className={styles.unreadBadge} aria-hidden="true">{unreadCount}</span>}
            </button>
          </nav>
          {notificationsOpen && (
            <NotificationsDialog onClose={() => setNotificationsOpen(false)} onViewed={onInboxViewed} />
          )}
        </>
      ) : <SignInPanel className={`${styles.signInPanel} home-guest-mount-slide ${styles.mountDelay7}`} />}
    </main>
  );
}
