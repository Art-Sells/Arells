import { redirect } from 'next/navigation';
import { getSessionFromAppCookies } from '../../lib/auth/session';
import { ensureAgentProfile } from '../../lib/server/agentProfiles';
import { getLocalAgentPreview } from '../../lib/server/localAgentPreview';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

export default async function MyAccountPage({ searchParams }: {
  searchParams?: { personal?: string | string[] };
}) {
  const session = await getSessionFromAppCookies();
  if (!session) redirect('/signin');
  const preview = searchParams?.personal !== '1' ? getLocalAgentPreview(session.email) : null;
  if (preview) redirect(`/${preview.handle}`);
  const profile = await ensureAgentProfile(session.email);
  redirect(`/${profile.handle}`);
}
