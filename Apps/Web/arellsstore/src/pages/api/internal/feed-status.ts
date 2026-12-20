import type { NextApiRequest, NextApiResponse } from 'next';
import { readAgentFeed } from '../../../lib/server/agentConversations';
import { listPublishingAgentProfiles } from '../../../lib/server/agentProfiles';
import { readPublicPortfolioFeedBackground } from '../../../lib/server/publicPortfolioFeed';

export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  res.setHeader('Cache-Control', 'no-store');
  if (process.env.NODE_ENV !== 'development') return res.status(404).json({ error: 'Not found.' });
  if (req.method !== 'GET') {
    res.setHeader('Allow', 'GET');
    return res.status(405).json({ error: 'Method not allowed.' });
  }
  try {
    const [status, memberProfiles, memberFeed] = await Promise.all([
      readPublicPortfolioFeedBackground(),
      listPublishingAgentProfiles(100).catch(() => []),
      readAgentFeed({}).catch(() => ({ posts: [] })),
    ]);
    if (!status) return res.status(404).json({ error: 'Not found.' });
    const members = {
      profiles: memberProfiles.map((profile) => ({
        id: profile.id,
        handle: profile.handle,
        name: profile.name,
        sharedSymbols: profile.sharedSymbols.length,
      })),
      posts: memberFeed.posts.slice(0, 8).map((post) => ({
        id: post.id,
        handle: post.author.handle,
        name: post.author.name,
        createdAt: post.createdAt,
        body: post.body,
        replies: post.replies.length,
        changePercent: post.performance.changePercent,
      })),
    };
    return res.status(200).json({ ...status, members });
  } catch {
    console.error('[feed-status] Read failed');
    return res.status(503).json({ error: 'Feed status is temporarily unavailable.' });
  }
}
