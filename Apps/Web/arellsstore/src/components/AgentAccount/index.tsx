'use client';

import Link from 'next/link';
import { useEffect, useRef, useState } from 'react';
import type { FeedPerformance } from '../../lib/agentFeed';
import { displaySymbol, PORTFOLIO_RANGES, type PortfolioRange, type PublicPortfolioSnapshot } from '../../lib/publicPortfolio';
import type { AgentOwnerView } from '../../lib/server/agentProfiles';
import AboutButton from '../AboutButton';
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
  staleSince?: string;
  viewerSignedIn: boolean;
  viewingLocalPreview?: boolean;
  /** Same destination as Home’s account button (local preview handle when mapped). */
  accountHandle?: string | null;
  owner?: AgentOwnerView;
};

const PAGE_SIZE = 4;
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
    if (!shown.has(symbol)) shown.set(symbol, { ...badge, symbol });
  }
  return [...shown.values()];
}

function rangePercent(
  range: PortfolioRange,
  pnlPercent: Props['pnlPercent'],
  performance: Props['performance'],
) {
  const listed = pnlPercent?.[range];
  if (listed != null && Number.isFinite(listed)) return listed;
  if (range !== '24hr') return null;
  const daily = performance?.changePercent;
  return daily != null && Number.isFinite(daily) ? daily : null;
}

/** Recover account equity from any period that published both $ and a non-zero %. */
function equityBase(
  pnlPercent: Props['pnlPercent'],
  pnlUsd: Props['pnlUsd'],
  performance: Props['performance'],
  pnlEquity: Props['pnlEquity'],
) {
  const stored = pnlEquity && PORTFOLIO_RANGES.map((key) => pnlEquity[key]).find((value) => value != null && value > 0);
  if (stored != null && Number.isFinite(stored)) return stored;
  for (const key of PORTFOLIO_RANGES) {
    const dollars = pnlUsd?.[key];
    const percent = rangePercent(key, pnlPercent, performance);
    if (dollars == null || percent == null || percent === 0) continue;
    if (!Number.isFinite(dollars) || !Number.isFinite(percent)) continue;
    const equity = dollars / (percent / 100);
    if (Number.isFinite(equity) && equity !== 0) return equity;
  }
  return null;
}

function periodPercent(
  range: PortfolioRange,
  pnlPercent: Props['pnlPercent'],
  pnlUsd: Props['pnlUsd'],
  performance: Props['performance'],
  pnlEquity: Props['pnlEquity'],
) {
  const dollars = pnlUsd?.[range];
  const opening = pnlEquity?.[range];
  // Vaults: % is always $ over that period's opening equity so Lost/Gained tracks the dollar line.
  if (dollars != null && Number.isFinite(dollars) && opening != null && opening > 0) {
    const fromEquity = (dollars / opening) * 100;
    if (Number.isFinite(fromEquity)) return fromEquity;
  }

  const listed = rangePercent(range, pnlPercent, performance);
  // A stored 0% with non-zero dollars is stale/wrong — fall through and recover.
  if (listed != null && !(listed === 0 && dollars != null && dollars !== 0)) return listed;

  if (dollars == null || !Number.isFinite(dollars)) return null;
  if (dollars === 0) return 0;

  const equity = equityBase(pnlPercent, pnlUsd, performance, pnlEquity);
  if (equity == null) return null;
  const estimated = (dollars / equity) * 100;
  return Number.isFinite(estimated) ? estimated : null;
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
  staleSince, viewerSignedIn, viewingLocalPreview = false, accountHandle, owner,
}: Props) {
  const badges = displayBadges(rawBadges);
  const canEditProfile = owner !== undefined && owner.id === feed.profileId;
  const editorId = canEditProfile ? owner?.id : undefined;
  const viewingOwnProfile = canEditProfile || viewingLocalPreview;
  const myAccountHandle = accountHandle ?? owner?.handle;
  const [range, setRange] = useState<PortfolioRange>('24hr');
  const [badgeLimit, setBadgeLimit] = useState(PAGE_SIZE);
  const [activity, setActivity] = useState<'posts' | 'replies'>(viewingOwnProfile ? 'posts' : 'replies');
  const [notificationsOpen, setNotificationsOpen] = useState(false);
  const [topNavVisible, setTopNavVisible] = useState(true);
  const { unreadCount, onInboxViewed } = useAgentNotificationBadge(notificationsOpen, viewerSignedIn);
  // Vaults keep dollar totals in the summary; funds only publish percent returns.
  const reportsDollars = PORTFOLIO_RANGES.some((key) => pnlUsd?.[key] != null);
  const amount = reportsDollars ? pnlUsd?.[range] : pnlPercent?.[range];
  const available = amount != null && Number.isFinite(amount);
  const shown = available
    ? amountParts(reportsDollars ? formatDollars(amount) : formatPercent(amount))
    : null;
  const period = pnlPeriods?.[range];
  const periodChange = periodPercent(range, pnlPercent, pnlUsd, performance, pnlEquity);
  const lastScrollY = useRef(0);

  useEffect(() => {
    // Reload / fresh navigation with a post hash should land on the plain profile URL.
    if (window.location.hash.startsWith('#post-')) {
      const { pathname, search } = window.location;
      window.history.replaceState(window.history.state, '', `${pathname}${search}`);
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
          <span className={styles.homeIcon} aria-hidden="true" />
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
              : <span className={styles.profileIcon} aria-hidden="true" />}
          </Link>
        )}
      </nav>
      <p className={`${styles.tagline} home-guest-mount-slide ${styles.mountDelay1}`}>
        {viewingOwnProfile ? 'helps my investments never die' : 'helps investments never die'}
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
        {staleSince && <p className={styles.updated}>Updated {formatDate(staleSince)}</p>}
      </section>
      <section className={`${styles.investments} home-guest-mount-slide ${styles.mountDelay4}`} aria-labelledby="agent-investments-title">
        <h2 id="agent-investments-title">{viewingOwnProfile ? 'My Investments' : 'Investments'}</h2>
        <div className={styles.badgePanel}>
          {badges.length > 0 ? (
            <>
              <ul id="agent-investment-badges" className={styles.badges} aria-label="Shared investment symbols">
                {badges.slice(0, badgeLimit).map(({ symbol, tone }) => (
                  <li key={symbol} className={styles.badge} data-tone={tone}>{symbol}</li>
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
            onClick={() => setActivity('posts')}>Help</button>
          <button type="button" className={styles.activityButton} aria-pressed={activity === 'replies'}
            onClick={() => setActivity('replies')}>Helped</button>
        </div>
        <LiveAgentFeed key={activity} {...feed} profileHandle={profile.handle} viewingOwnProfile={viewingOwnProfile}
          activity={activity} hideTitle />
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
              <span className={styles.notificationsIcon} aria-hidden="true" />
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
