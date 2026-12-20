import { cache } from 'react';
import type { Metadata } from 'next';
import { notFound, redirect } from 'next/navigation';
import AgentAccount from '../../components/AgentAccount';
import { isStablecoin } from '../../lib/assetDisplayName';
import { getSessionFromAppCookies } from '../../lib/auth/session';
import {
  agentOwnerView, getAgentProfileByEmail, getPublicAgentBadges, shareSyncedHoldingsByDefault, type AgentProfile,
} from '../../lib/server/agentProfiles';
import {
  readInvestmentConnectionStatus, readInvestmentSnapshot, syncInvestmentSnapshot,
} from '../../lib/server/investments';
import { readMemberPortfolioReturns } from '../../lib/server/investments/memberReturns';
import { refreshIsDue } from '../../lib/server/investments/refreshInterval';
import { getLocalAgentPreview } from '../../lib/server/localAgentPreview';
import {
  findAgentProfile, memberReturns, readMemberDayChange, readProfileSnapshot, shareCard, shareCardImage,
} from '../../lib/server/profilePage';
export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

type Props = { params: { agentName: string } };
const findProfile = cache(findAgentProfile);

async function getViewerOwnerView(session: { email: string } | null, viewed?: AgentProfile) {
  if (!session) return undefined;
  const viewer = viewed?.email === session.email
    ? viewed
    : await getAgentProfileByEmail(session.email).catch(() => null);
  return viewer ? agentOwnerView(viewer) : undefined;
}

function accountHandleFor(owner?: ReturnType<typeof agentOwnerView>) {
  return owner?.handle ?? null;
}

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const result = await findProfile(params.agentName);
  if (!result) return {};
  const { handle, name } = result.profile;
  const images = [shareCardImage(shareCard(result.profile))];
  return {
    title: name,
    alternates: { canonical: `/${handle}` },
    openGraph: { type: 'profile', username: handle, title: name, url: `/${handle}`, images },
    twitter: { card: 'summary_large_image', title: name, images },
  };
}

export default async function AgentProfilePage({ params }: Props) {
  const [result, session] = await Promise.all([findProfile(params.agentName), getSessionFromAppCookies()]);
  if (!result) notFound();
  const { profile } = result;
  // Old names and case variants follow the current handle. The same owner can reclaim an old name.
  if (params.agentName !== profile.handle) redirect(`/${profile.handle}`);
  const publicProfile = { name: profile.name, handle: profile.handle, avatarUrl: profile.avatarUrl };

  if (result.kind === 'managed') {
    const [snapshot, owner] = await Promise.all([
      readProfileSnapshot(profile.handle),
      getViewerOwnerView(session),
    ]);
    const preview = getLocalAgentPreview(session?.email);
    const managedHoldings = snapshot?.holdings ?? [];
    const managedBadges = managedHoldings.some((holding) => isStablecoin(holding.symbol))
      ? managedHoldings.filter((holding) => !isStablecoin(holding.symbol))
      : managedHoldings;
    return (
      <AgentAccount key={profile.handle} profile={publicProfile} feed={{ publicHandle: profile.handle }}
        badges={managedBadges} investmentsUnavailable={!snapshot || snapshot.holdingsUnavailable === true}
        performance={snapshot?.performance} pnlUsd={snapshot?.pnlUsd} pnlPercent={snapshot?.pnlPercent}
        pnlEquity={snapshot?.pnlEquity} pnlPeriods={snapshot?.pnlPeriods}
        viewerSignedIn={Boolean(session)} owner={owner}
        accountHandle={accountHandleFor(owner)}
        viewingLocalPreview={preview?.handle === profile.handle} />
    );
  }

  if (session?.email === result.profile.email) {
    const [status, currentSnapshot] = await Promise.all([
      readInvestmentConnectionStatus(session.email).catch(() => null),
      readInvestmentSnapshot(session.email).catch(() => null),
    ]);
    const hasActiveConnection = Boolean(status?.connections.some((connection) => connection.status !== 'disabled'));
    const snapshotStale = refreshIsDue(currentSnapshot?.updatedAt);
    const hasPending = Boolean(status?.connections.some((connection) => connection.status === 'pending'));
    if (hasActiveConnection && (hasPending || snapshotStale)) {
      await Promise.race([
        syncInvestmentSnapshot(session.email, { refresh: snapshotStale }).catch(() => null),
        new Promise((resolve) => setTimeout(resolve, 5_000)),
      ]);
    }
    if (status?.connections.length) await shareSyncedHoldingsByDefault(session.email).catch(() => null);
  }

  const profileAfterSync = session?.email === result.profile.email
    ? await getAgentProfileByEmail(session.email).catch(() => null)
    : null;
  const viewedProfile = profileAfterSync ?? result.profile;
  const [badges, owner, dayChange, portfolioReturns] = await Promise.all([
    getPublicAgentBadges(viewedProfile),
    getViewerOwnerView(session, viewedProfile),
    readMemberDayChange(viewedProfile),
    readMemberPortfolioReturns(viewedProfile.email).catch(() => null),
  ]);
  const pnlPercent = portfolioReturns?.pnlPercent ?? memberReturns(dayChange);
  return (
    <AgentAccount key={profile.handle} profile={publicProfile} feed={{ profileId: result.profile.id }}
      badges={badges} pnlUsd={portfolioReturns?.pnlUsd} pnlPercent={pnlPercent} pnlEquity={portfolioReturns?.pnlEquity}
      viewerSignedIn={Boolean(session)} owner={owner}
      accountHandle={accountHandleFor(owner)} />
  );
}
