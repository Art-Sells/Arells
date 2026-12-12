import type { NextApiRequest, NextApiResponse } from 'next';
import { getSessionFromRequest } from '../../../lib/auth/session';
import { ensureAgentProfile } from '../../../lib/server/agentProfiles';
import { getLocalAgentPreview } from '../../../lib/server/localAgentPreview';

export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  res.setHeader('Cache-Control', 'private, no-store');
  if (req.method !== 'POST') {
    res.setHeader('Allow', 'POST');
    return res.status(405).end();
  }
  if (req.headers['content-type']?.split(';', 1)[0].trim().toLowerCase() !== 'application/json') {
    return res.status(415).end();
  }
  const session = await getSessionFromRequest(req);
  if (!session) return res.status(401).end();
  try {
    const profile = await ensureAgentProfile(session.email);
    const preview = getLocalAgentPreview(session.email);
    return res.status(200).json({ handle: preview?.handle ?? profile.handle });
  } catch {
    // Home retries profile creation without blocking sign-in.
    return res.status(503).end();
  }
}
