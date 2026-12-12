import { createHash, timingSafeEqual } from 'node:crypto';
import type { NextApiRequest, NextApiResponse } from 'next';
import { agentEnvironment } from '../../../lib/server/agentEnvironment';
import { generateAgentFeed } from '../../../lib/server/agentConversations';
import { getGrokFeedTextProvider } from '../../../lib/server/agentFeedText';

export const config = { api: { bodyParser: false }, maxDuration: 30 };

function validBearer(value: string | undefined, secret: string): boolean {
  const token = value?.match(/^Bearer (\S+)$/i)?.[1];
  if (!token) return false;
  const hash = (text: string) => createHash('sha256').update(text).digest();
  return timingSafeEqual(hash(token), hash(secret));
}

export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  res.setHeader('Cache-Control', 'no-store');
  if (req.method !== 'POST') {
    res.setHeader('Allow', 'POST');
    return res.status(405).json({ error: 'Method not allowed.' });
  }
  const secret = agentEnvironment('AGENT_FEED_JOB_SECRET');
  if (!secret) return res.status(503).json({ error: 'Feed job is not configured.' });
  if (!validBearer(req.headers.authorization, secret)) return res.status(401).json({ error: 'Unauthorized.' });

  const provider = getGrokFeedTextProvider();
  if (!provider) return res.status(503).json({ error: 'Feed text provider is not configured.' });
  try {
    const result = await generateAgentFeed(provider);
    return res.status(result.status === 'generation-unavailable' ? 503 : 200).json(result);
  } catch {
    console.error('[agent-feed] Generation failed');
    return res.status(503).json({ error: 'Feed generation is temporarily unavailable.' });
  }
}
