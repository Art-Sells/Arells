import { createHash, timingSafeEqual } from 'node:crypto';
import type { NextApiRequest, NextApiResponse } from 'next';
import { agentEnvironment } from '../../../lib/server/agentEnvironment';
import { getGrokFeedTextProvider } from '../../../lib/server/agentFeedText';
import { generatePublicPortfolioFeed } from '../../../lib/server/publicPortfolioFeed';
import { syncPublicPortfolioSnapshots } from '../../../lib/server/publicPortfolios';

export const config = { api: { bodyParser: false }, maxDuration: 30 };

function validBearer(value: string | undefined, secret: string): boolean {
  const token = value?.match(/^Bearer (\S+)$/i)?.[1];
  if (!token) return false;
  const digest = (text: string) => createHash('sha256').update(text).digest();
  return timingSafeEqual(digest(token), digest(secret));
}

export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  res.setHeader('Cache-Control', 'no-store');
  if (req.method !== 'POST') {
    res.setHeader('Allow', 'POST');
    return res.status(405).json({ error: 'Method not allowed.' });
  }
  const secret = agentEnvironment('AGENT_FEED_JOB_SECRET');
  if (!secret) return res.status(503).json({ error: 'Portfolio job is not configured.' });
  if (!validBearer(req.headers.authorization, secret)) return res.status(401).json({ error: 'Unauthorized.' });

  const { action } = req.query;
  if (action !== 'sync' && action !== 'publish') return res.status(400).json({ error: 'Unknown portfolio job.' });
  try {
    if (action === 'sync') return res.status(200).json(await syncPublicPortfolioSnapshots());
    const provider = getGrokFeedTextProvider(undefined, 'public-feed');
    if (!provider) return res.status(503).json({ error: 'Feed text provider is not configured.' });
    const result = await generatePublicPortfolioFeed(provider);
    return res.status(result.status === 'generation-unavailable' ? 503 : 200).json(result);
  } catch {
    console.error('[public-portfolio-feed] Scheduled job failed');
    return res.status(503).json({ error: 'The portfolio job is temporarily unavailable.' });
  }
}
