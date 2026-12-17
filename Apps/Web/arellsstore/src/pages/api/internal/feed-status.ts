import type { NextApiRequest, NextApiResponse } from 'next';
import { readPublicPortfolioFeedBackground } from '../../../lib/server/publicPortfolioFeed';

export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  res.setHeader('Cache-Control', 'no-store');
  if (process.env.NODE_ENV !== 'development') return res.status(404).json({ error: 'Not found.' });
  if (req.method !== 'GET') {
    res.setHeader('Allow', 'GET');
    return res.status(405).json({ error: 'Method not allowed.' });
  }
  try {
    const status = await readPublicPortfolioFeedBackground();
    if (!status) return res.status(404).json({ error: 'Not found.' });
    return res.status(200).json(status);
  } catch {
    console.error('[feed-status] Read failed');
    return res.status(503).json({ error: 'Feed status is temporarily unavailable.' });
  }
}
