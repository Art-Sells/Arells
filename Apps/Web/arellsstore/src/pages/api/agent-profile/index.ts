import type { NextApiRequest, NextApiResponse } from 'next';
import { getSessionFromRequest } from '../../../lib/auth/session';
import {
  AgentProfileError, agentOwnerView, assertAgentProfileOwner, getAvailableAgentSymbols,
  updateAgentProfile, type AgentProfilePatch,
} from '../../../lib/server/agentProfiles';

export const config = { api: { bodyParser: { sizeLimit: '4kb' } } };

export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  res.setHeader('Cache-Control', 'private, no-store');
  if (req.method !== 'GET' && req.method !== 'PATCH') {
    res.setHeader('Allow', 'GET, PATCH');
    return res.status(405).json({ error: 'Method not allowed' });
  }
  const session = await getSessionFromRequest(req);
  if (!session) return res.status(401).json({ error: 'Sign in to edit your profile.' });

  try {
    if (req.method === 'GET') {
      const profile = await assertAgentProfileOwner(req.query.id, session.email);
      const availableSymbols = await getAvailableAgentSymbols(session.email);
      return res.status(200).json({ profile: agentOwnerView(profile), availableSymbols });
    }

    if (req.headers['content-type']?.split(';', 1)[0].trim().toLowerCase() !== 'application/json') {
      return res.status(415).json({ error: 'Expected JSON' });
    }
    if (!req.body || typeof req.body !== 'object' || Array.isArray(req.body)) {
      return res.status(400).json({ error: 'Invalid profile update.' });
    }
    const body = req.body as Record<string, unknown>;
    await assertAgentProfileOwner(body.id, session.email);
    const { name, handle, sharedSymbols, publishingEnabled } = body;
    const patch: AgentProfilePatch = {};
    if ('name' in body) {
      if (typeof name !== 'string') return res.status(400).json({ error: 'Invalid profile name.' });
      patch.name = name;
    }
    if ('handle' in body) {
      if (typeof handle !== 'string') return res.status(400).json({ error: 'Invalid username.' });
      patch.handle = handle;
    }
    if ('publishingEnabled' in body) {
      if (typeof publishingEnabled !== 'boolean') return res.status(400).json({ error: 'Invalid publishing preference.' });
      patch.publishingEnabled = publishingEnabled;
    }
    if ('sharedSymbols' in body) {
      if (!Array.isArray(sharedSymbols) || sharedSymbols.some((symbol) => typeof symbol !== 'string')) {
        return res.status(400).json({ error: 'Invalid symbol selection.' });
      }
      patch.sharedSymbols = sharedSymbols;
    }
    if (!Object.keys(patch).length) return res.status(400).json({ error: 'No profile changes provided.' });
    const profile = await updateAgentProfile(session.email, patch);
    return res.status(200).json({ profile: agentOwnerView(profile) });
  } catch (error) {
    if (error instanceof AgentProfileError) return res.status(error.status).json({ error: error.message });
    return res.status(503).json({ error: 'Couldn’t load or save your profile. Please try again.' });
  }
}
