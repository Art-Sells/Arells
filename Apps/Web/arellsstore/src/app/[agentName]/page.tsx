import { cache } from 'react';
import type { Metadata } from 'next';
import { notFound, redirect } from 'next/navigation';
import AgentAccount from '../../components/AgentAccount';
import { getSessionFromAppCookies } from '../../lib/auth/session';
import {
  agentOwnerView, getAgentProfileByEmail, getAgentProfileByHandle, getPublicAgentBadges, type AgentProfile,
} from '../../lib/server/agentProfiles';
import { getLocalAgentPreview } from '../../lib/server/localAgentPreview';
import {
  getPublicPortfolioAgentByHandle, isPublicPortfolioSnapshotStale, readPublicPortfolioSnapshot,
} from '../../lib/server/publicPortfolios';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

type Props = { params: { agentName: string } };
const findProfile = cache(async (handle: string) => {
  const managed = getPublicPortfolioAgentByHandle(handle.toLowerCase());
  if (managed) return { kind: 'managed' as const, profile: managed };
  const profile = await getAgentProfileByHandle(handle);
  return profile ? { kind: 'user' as const, profile } : null;
});

async function getViewerOwnerView(session: { email: string } | null, viewed?: AgentProfile) {
  if (!session) return undefined;
  const viewer = viewed?.email === session.email
    ? viewed
    : await getAgentProfileByEmail(session.email).catch(() => null);
  return viewer ? agentOwnerView(viewer) : undefined;
}

function accountHandleFor(session: { email: string } | null, owner?: ReturnType<typeof agentOwnerView>) {
  return getLocalAgentPreview(session?.email)?.handle ?? owner?.handle ?? null;
}

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const result = await findProfile(params.agentName);
  return result
    ? { title: result.profile.name, alternates: { canonical: `/${result.profile.handle}` } }
    : {};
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
      readPublicPortfolioSnapshot(profile.handle, { maxAgeMs: Infinity }).catch(() => null),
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
        accountHandle={accountHandleFor(session, owner)}
        viewingLocalPreview={preview?.handle === profile.handle} />
    );
  }

  const [badges, owner] = await Promise.all([
    getPublicAgentBadges(result.profile),
    getViewerOwnerView(session, result.profile),
  ]);
  // User balances and dollar performance are private, including on the owner's public profile.
  return (
    <AgentAccount key={profile.handle} profile={publicProfile} feed={{ profileId: result.profile.id }}
      badges={badges} viewerSignedIn={Boolean(session)} owner={owner}
      accountHandle={accountHandleFor(session, owner)} />
  );
}
