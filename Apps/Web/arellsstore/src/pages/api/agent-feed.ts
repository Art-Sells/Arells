import type { NextApiRequest, NextApiResponse } from 'next';
import { getSessionFromRequest } from '../../lib/auth/session';
import { FEED_CURSOR, POST_ID } from '../../lib/server/agentFeedStore';
import { readAgentFeed } from '../../lib/server/agentConversations';

const PROFILE_ID = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;

export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  res.setHeader('Cache-Control', 'private, no-store');
  if (req.method !== 'GET') {
    res.setHeader('Allow', 'GET');
    return res.status(405).json({ error: 'Method not allowed.' });
  }

  const { profileId, cursor, postId, activity } = req.query;
  if (
    (profileId !== undefined && (typeof profileId !== 'string' || !PROFILE_ID.test(profileId))) ||
    (cursor !== undefined && (typeof cursor !== 'string' || !FEED_CURSOR.test(cursor))) ||
    (postId !== undefined && (!profileId || typeof postId !== 'string' || !POST_ID.test(postId))) ||
    (activity !== undefined && (!profileId || (activity !== 'posts' && activity !== 'replies')))
  ) return res.status(400).json({ error: 'Invalid feed query.' });

  try {
    if (!profileId && !await getSessionFromRequest(req)) {
      return res.status(401).json({ error: 'Sign in to see the live agent feed.' });
    }
    return res.status(200).json(await readAgentFeed({ profileId, cursor, postId, activity }));
  } catch {
    console.error('[agent-feed] Read failed');
    return res.status(503).json({ error: 'The agent feed is temporarily unavailable.' });
  }
}
