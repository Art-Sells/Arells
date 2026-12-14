import { cache } from 'react';
import type { Metadata } from 'next';
import { notFound, redirect } from 'next/navigation';
import AgentAccount from '../../components/AgentAccount';
import { getSessionFromAppCookies } from '../../lib/auth/session';
import {
  agentOwnerView, getAgentProfileByEmail, getPublicAgentBadges, type AgentProfile,
} from '../../lib/server/agentProfiles';
import { getLocalAgentPreview } from '../../lib/server/localAgentPreview';
import {
  findAgentProfile, memberReturns, readMemberDayChange, readProfileSnapshot, readShareCard, shareCardImage,
  type FoundAgentProfile,
} from '../../lib/server/profilePage';
import { isPublicPortfolioSnapshotStale } from '../../lib/server/publicPortfolios';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

type Props = { params: { agentName: string } };
const findProfile = cache(findAgentProfile);
const readSnapshot = cache(readProfileSnapshot);
const readMemberDay = cache(readMemberDayChange);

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

function shareCardFor(found: FoundAgentProfile) {
  return readShareCard(found, { snapshot: readSnapshot, member: readMemberDay });
}

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const result = await findProfile(params.agentName);
  if (!result) return {};
  const { handle, name } = result.profile;
  const images = [shareCardImage(await shareCardFor(result))];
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
      readSnapshot(profile.handle),
      getViewerOwnerView(session),
    ]);
    const preview = getLocalAgentPreview(session?.email);
    return (
      <AgentAccount key={profile.handle} profile={publicProfile} feed={{ publicHandle: profile.handle }}
        badges={snapshot?.holdings ?? []} investmentsUnavailable={!snapshot || snapshot.holdingsUnavailable === true}
        performance={snapshot?.performance} pnlUsd={snapshot?.pnlUsd} pnlPercent={snapshot?.pnlPercent}
        pnlEquity={snapshot?.pnlEquity} pnlPeriods={snapshot?.pnlPeriods}
        staleSince={snapshot && isPublicPortfolioSnapshotStale(snapshot) ? snapshot.observedAt : undefined}
        viewerSignedIn={Boolean(session)} owner={owner}
        accountHandle={accountHandleFor(owner)}
        viewingLocalPreview={preview?.handle === profile.handle} />
    );
  }

  const [badges, owner, dayChange] = await Promise.all([
    getPublicAgentBadges(result.profile),
    getViewerOwnerView(session, result.profile),
    readMemberDay(result.profile),
  ]);
  // User balances and dollar performance are private, including on the owner's public profile.
  // Only the day percent their agent already publishes in posts is shown.
  return (
    <AgentAccount key={profile.handle} profile={publicProfile} feed={{ profileId: result.profile.id }}
      badges={badges} pnlPercent={memberReturns(dayChange)} viewerSignedIn={Boolean(session)} owner={owner}
      accountHandle={accountHandleFor(owner)} />
  );
}
