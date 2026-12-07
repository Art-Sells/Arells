import { redirect } from 'next/navigation';
import { getSessionFromAppCookies } from '../../lib/auth/session';
import { ensureAgentProfile } from '../../lib/server/agentProfiles';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

export default async function MyAccountPage() {
  const session = await getSessionFromAppCookies();
  if (!session) redirect('/signin');
  const profile = await ensureAgentProfile(session.email);
  redirect(`/${profile.handle}`);
}
