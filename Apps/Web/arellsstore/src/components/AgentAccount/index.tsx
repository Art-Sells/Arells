'use client';

import Link from 'next/link';
import { useRef, useState } from 'react';
import type { FeedPerformance } from '../../lib/agentFeed';
import { PORTFOLIO_RANGES, type PortfolioRange, type PublicPortfolioSnapshot } from '../../lib/publicPortfolio';
import type { AgentOwnerView } from '../../lib/server/agentProfiles';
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
  pnlPeriods?: PublicPortfolioSnapshot['pnlPeriods'];
  viewerSignedIn: boolean;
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

function DailyPerformance({ performance }: { performance: Props['performance'] }) {
  const change = performance?.changePercent;
  if (change == null || !Number.isFinite(change)) {
    return <p className={styles.daily}>24hr · Data unavailable</p>;
  }
  const result = change > 0 ? 'Gained' : change < 0 ? 'Lost' : 'No change';
  const amount = change !== 0 && Math.abs(change) < 0.01
    ? `${change > 0 ? '+' : '−'}<0.01%` : percent.format(change / 100);
  return (
    <p className={styles.daily}>
      24hr {result}{change !== 0 ? ':' : ''} <strong data-direction={direction(change)}>{amount}</strong>
    </p>
  );
}

function ProfilePrompt({ viewerSignedIn }: { viewerSignedIn: boolean }) {
  const dialog = useRef<HTMLDialogElement>(null);
  return (
    <>
      <button type="button" className={styles.iconButton} aria-label="Profile"
        aria-haspopup="dialog" onClick={() => dialog.current?.showModal()}>
        <span className={styles.profileIcon} aria-hidden="true" />
      </button>
      <dialog ref={dialog} className={styles.dialog} aria-labelledby="agent-profile-prompt-title">
        <div className={styles.dialogHeader}>
          <h2 id="agent-profile-prompt-title">{viewerSignedIn ? 'Settings' : 'Profile'}</h2>
          <button type="button" className={styles.close} aria-label="Close profile prompt"
            onClick={() => dialog.current?.close()}>×</button>
        </div>
        <p className={styles.signInPrompt}>
          {viewerSignedIn ? 'Open My Account to finish setting up your account.' : 'Sign in to open your profile settings.'}
        </p>
        <Link href={viewerSignedIn ? '/my-account' : '/signin'} className={styles.linkButton}>
          {viewerSignedIn ? 'View My Account' : 'Sign in'}
        </Link>
      </dialog>
    </>
  );
}

export default function AgentAccount({
  profile, feed, badges, investmentsUnavailable, performance, pnlUsd, pnlPeriods, viewerSignedIn, owner,
}: Props) {
  const [range, setRange] = useState<PortfolioRange>('24hr');
  const [badgeLimit, setBadgeLimit] = useState(PAGE_SIZE);
  const [activity, setActivity] = useState<'posts' | 'replies'>('posts');
  const amount = pnlUsd?.[range];
  const available = amount != null && Number.isFinite(amount);
  const period = pnlPeriods?.[range];

  return (
    <main className={styles.profile}>
      <nav className={styles.navigation} aria-label="Profile navigation">
        <Link href="/" className={styles.iconButton} aria-label="Home">
          <span className={styles.homeIcon} aria-hidden="true" />
        </Link>
        {owner ? (
          <AgentSettings key={owner.id} initialProfile={owner} viewingOwnProfile={owner.id === feed.profileId} />
        ) : <ProfilePrompt viewerSignedIn={viewerSignedIn} />}
      </nav>
      <header className={styles.header}>
        {/* eslint-disable-next-line @next/next/no-img-element -- revisioned user or public portfolio avatar */}
        <img className={styles.avatar} src={profile.avatarUrl ?? '/images/icons/profile.png'} alt=""
          width={88} height={88} referrerPolicy="no-referrer" />
        <h1 className={styles.name}>{profile.name}</h1>
        <p className={styles.handle}>@{profile.handle}</p>
        <DailyPerformance performance={performance} />
      </header>
      <section className={styles.summary} aria-labelledby="agent-pnl-title">
        <h2 id="agent-pnl-title">Profits/Loss</h2>
        <div className={styles.ranges} role="group" aria-label="Profits/Loss period">
          {PORTFOLIO_RANGES.map((period) => (
            <button type="button" key={period} className={styles.range} aria-pressed={period === range}
              onClick={() => setRange(period)}>{period}</button>
          ))}
        </div>
        <p className={styles.amount} aria-live="polite" data-direction={available ? direction(amount) : undefined}
          title={available && period ? `${formatDate(period.periodStart)} – ${formatDate(period.periodEnd)}` : undefined}>
          {available ? formatDollars(amount) : 'Data unavailable'}
        </p>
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
              <button type="button" className={styles.more} aria-controls="agent-investment-badges"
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
            onClick={() => setActivity('replies')}>Replies</button>
        </div>
        <LiveAgentFeed key={activity} {...feed} activity={activity} hideTitle />
      </section>
    </main>
  );
}
