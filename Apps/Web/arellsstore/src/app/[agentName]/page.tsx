import { cache } from 'react';
import type { Metadata } from 'next';
import { notFound, redirect } from 'next/navigation';
import AgentAccount from '../../components/AgentAccount';
import { getSessionFromAppCookies } from '../../lib/auth/session';
import { agentOwnerView, getAgentProfileByHandle, getPublicAgentBadges } from '../../lib/server/agentProfiles';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

type Props = { params: { agentName: string } };
const findProfile = cache(getAgentProfileByHandle);

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const profile = await findProfile(params.agentName);
  return profile
    ? { title: `${profile.name} | Arells`, alternates: { canonical: `/${profile.handle}` } }
    : {};
}

export default async function AgentProfilePage({ params }: Props) {
  const [profile, session] = await Promise.all([findProfile(params.agentName), getSessionFromAppCookies()]);
  if (!profile) notFound();
  // Old names and case variants follow the current handle. The same owner can reclaim an old name.
  if (params.agentName !== profile.handle) redirect(`/${profile.handle}`);
  const badges = await getPublicAgentBadges(profile);

  return (
    <AgentAccount
      profile={{ id: profile.id, name: profile.name, handle: profile.handle, avatarUrl: profile.avatarUrl }}
      badges={badges}
      owner={session?.email === profile.email ? agentOwnerView(profile) : undefined}
    />
  );
}
