import type { NextApiRequest, NextApiResponse } from 'next';
import { getSessionFromRequest } from '../../../lib/auth/session';
import { checkAgentHandle } from '../../../lib/server/agentProfiles';

export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  res.setHeader('Cache-Control', 'private, no-store');
  if (req.method !== 'GET') {
    res.setHeader('Allow', 'GET');
    return res.status(405).json({ error: 'Method not allowed' });
  }
  const session = await getSessionFromRequest(req);
  if (!session) return res.status(401).json({ error: 'Sign in to change your username.' });
  const { handle } = req.query;
  if (typeof handle !== 'string') return res.status(400).json({ error: 'Invalid username.' });
  try {
    return res.status(200).json({ status: await checkAgentHandle(session.email, handle) });
  } catch {
    return res.status(503).json({ error: 'Couldn’t check that username. Please try again.' });
  }
}
