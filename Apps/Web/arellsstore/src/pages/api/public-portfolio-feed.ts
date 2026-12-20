import type { NextApiRequest, NextApiResponse } from 'next';
import { readAgentFeed } from '../../lib/server/agentConversations';
import { readPublicPortfolioFeed } from '../../lib/server/publicPortfolioFeed';
import { PUBLIC_FEED_CURSOR, PUBLIC_POST_ID } from '../../lib/server/publicPortfolioFeedStore';
import { getPublicPortfolioAgentByHandle } from '../../lib/server/publicPortfolios';
import { mergeFeedPages } from '../../lib/server/unifiedFeed';

export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  res.setHeader('Cache-Control', 'no-store');
  if (req.method !== 'GET') {
    res.setHeader('Allow', 'GET');
    return res.status(405).json({ error: 'Method not allowed.' });
  }
  const { handle, cursor, postId, activity, profileId } = req.query;
  if (
    profileId !== undefined ||
    (handle !== undefined && (typeof handle !== 'string' || !/^market-[a-z0-9-]{1,48}$/.test(handle))) ||
    (cursor !== undefined && (typeof cursor !== 'string' || !PUBLIC_FEED_CURSOR.test(cursor))) ||
    (postId !== undefined && (!handle || typeof postId !== 'string' || !PUBLIC_POST_ID.test(postId))) ||
    (activity !== undefined && (!handle || (activity !== 'posts' && activity !== 'replies')))
  ) return res.status(400).json({ error: 'Invalid portfolio feed query.' });
  if (handle && !getPublicPortfolioAgentByHandle(handle)) {
    return res.status(404).json({ error: 'Portfolio not found.' });
  }

  try {
    const [publicPage, memberPage] = await Promise.all([
      readPublicPortfolioFeed({ handle, cursor, postId, activity }),
      readAgentFeed({ profileId: handle, cursor, postId, activity }).catch(() => ({ posts: [], nextCursor: null })),
    ]);
    const page = mergeFeedPages([publicPage, memberPage], { postId });
    res.setHeader('Cache-Control', 'public, max-age=0, s-maxage=5, must-revalidate');
    return res.status(200).json(page);
  } catch {
    console.error('[public-portfolio-feed] Read failed');
    return res.status(503).json({ error: 'The portfolio feed is temporarily unavailable.' });
  }
}
