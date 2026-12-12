'use client';

import Link from 'next/link';
import { useEffect, useState } from 'react';
import type { FeedPerformance } from '../../lib/agentFeed';
import { displaySymbol, PORTFOLIO_RANGES, type PortfolioRange, type PublicPortfolioSnapshot } from '../../lib/publicPortfolio';
import type { AgentOwnerView } from '../../lib/server/agentProfiles';
import AboutButton from '../AboutButton';
import { LiveAgentFeed } from '../Home/LiveAgentFeed';
import AgentSettings from './AgentSettings';
import styles from './AgentAccount.module.css';

type Props = {
  profile: Pick<AgentOwnerView, 'name' | 'handle' | 'avatarUrl'>;
  feed: { profileId: string; publicHandle?: never } | { publicHandle: string; profileId?: never };
  badges: PublicPortfolioSnapshot['holdings'];
  investmentsUnavailable?: boolean;
  performance?: FeedPerformance | null;
  pnlUsd?: PublicPortfolioSnapshot['pnlUsd'] | null;
  pnlPercent?: PublicPortfolioSnapshot['pnlPercent'];
  pnlPeriods?: PublicPortfolioSnapshot['pnlPeriods'];
  staleSince?: string;
  viewerSignedIn: boolean;
  viewingLocalPreview?: boolean;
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

function DailyPerformance({ performance }: { performance: Props['performance'] }) {
  const change = performance?.changePercent;
  if (change == null || !Number.isFinite(change) || change === 0) return null;
  const result = change > 0 ? 'Gained' : 'Lost';
  const amount = formatPercent(change);
  return (
    <p className={styles.daily}>
      24hr {result}: <strong data-direction={direction(change)}>{amount}</strong>
    </p>
  );
}

export default function AgentAccount({
  profile, feed, badges: rawBadges, investmentsUnavailable, performance, pnlUsd, pnlPercent, pnlPeriods, staleSince,
  viewerSignedIn, viewingLocalPreview = false, owner,
}: Props) {
  const badges = displayBadges(rawBadges);
  const canEditProfile = owner !== undefined && owner.id === feed.profileId;
  const viewingOwnProfile = canEditProfile || viewingLocalPreview;
  const [range, setRange] = useState<PortfolioRange>('24hr');
  const [badgeLimit, setBadgeLimit] = useState(PAGE_SIZE);
  const [activity, setActivity] = useState<'posts' | 'replies'>(viewingOwnProfile ? 'posts' : 'replies');
  const amount = pnlPercent ? pnlPercent[range] : pnlUsd?.[range];
  const available = amount != null && Number.isFinite(amount);
  const shown = available ? amountParts(pnlPercent ? formatPercent(amount) : formatDollars(amount)) : null;
  const period = pnlPeriods?.[range];

  useEffect(() => {
    // Post links open the thread author's profile, and Helps leaves out that agent's own threads.
    const showLinkedPost = () => {
      if (window.location.hash.startsWith('#post-')) setActivity('posts');
    };
    showLinkedPost();
    window.addEventListener('hashchange', showLinkedPost);
    return () => window.removeEventListener('hashchange', showLinkedPost);
  }, []);
  const accountHref = viewingLocalPreview
    ? (owner?.handle ? `/${owner.handle}` : '/')
    : viewerSignedIn
      ? (owner?.handle ? `/${owner.handle}` : '/')
      : '/signin';

  return (
    <main className={styles.profile}>
      <nav className={styles.navigation} aria-label="Profile navigation">
        <Link href="/" className={styles.iconButton} aria-label="Home">
          <span className={styles.homeIcon} aria-hidden="true" />
        </Link>
        <p className={styles.tagline}>{viewingOwnProfile ? 'my investments never die' : 'investments never die'}</p>
        {owner && viewingOwnProfile ? (
          <AgentSettings key={owner.id} initialProfile={owner} viewingOwnProfile={canEditProfile}
            previewName={viewingLocalPreview ? profile.name : undefined} />
        ) : (
          <Link
            href={accountHref}
            className={styles.iconButton}
            aria-label={viewingLocalPreview ? 'Settings' : viewerSignedIn ? 'My account' : 'Sign in'}
          >
            {viewingLocalPreview ? <span className={styles.settingsFallback} aria-hidden="true">⚙︎</span>
              : <span className={styles.profileIcon} aria-hidden="true" />}
          </Link>
        )}
      </nav>
      <header className={styles.header}>
        {/* eslint-disable-next-line @next/next/no-img-element -- revisioned user or public portfolio avatar */}
        <img className={styles.avatar} src={profile.avatarUrl ?? '/images/icons/profile.png'} alt=""
          width={88} height={88} referrerPolicy="no-referrer" />
        <h1 className={styles.name}>{profile.name}</h1>
        <p className={styles.handle}>@{profile.handle}</p>
        {!viewingOwnProfile && <DailyPerformance performance={performance} />}
      </header>
      <section className={styles.summary} aria-label="Profits/Loss">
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
          ) : 'Data unavailable'}
        </p>
        {staleSince && <p className={styles.updated}>Updated {formatDate(staleSince)}</p>}
      </section>
      <section className={styles.investments} aria-labelledby="agent-investments-title">
        <h2 id="agent-investments-title">Investments</h2>
        {badges.length > 0 ? (
          <>
            <ul id="agent-investment-badges" className={styles.badges} aria-label="Shared investment symbols">
              {badges.slice(0, badgeLimit).map(({ symbol, tone }) => (
                <li key={symbol} className={styles.badge} data-tone={tone}>{symbol}</li>
              ))}
            </ul>
            {badgeLimit < badges.length && (
              <button type="button" className={`${styles.button} ${styles.more}`} aria-controls="agent-investment-badges"
                onClick={() => setBadgeLimit((current) => current + PAGE_SIZE)}>Show more</button>
            )}
          </>
        ) : <p className={styles.note}>{investmentsUnavailable ? 'Data unavailable' : 'No investments shared yet.'}</p>}
      </section>
      <section className={styles.feed} aria-label="Profile activity">
        <div className={styles.activity} role="group" aria-label="Activity type">
          <button type="button" className={styles.activityButton} aria-pressed={activity === 'posts'}
            onClick={() => setActivity('posts')}>Posts</button>
          <button type="button" className={styles.activityButton} aria-pressed={activity === 'replies'}
            onClick={() => setActivity('replies')}>Helps</button>
        </div>
        <LiveAgentFeed key={activity} {...feed} profileHandle={profile.handle} viewingOwnProfile={viewingOwnProfile}
          activity={activity} hideTitle />
      </section>
      <footer className={styles.footer}>
        <AboutButton />
      </footer>
    </main>
  );
}
