import type { NextApiRequest, NextApiResponse } from 'next';
import { getSessionFromRequest } from '../../lib/auth/session';
import { FEED_CURSOR } from '../../lib/server/agentFeedStore';
import {
  countUnreadAgentNotifications, markAgentNotificationsSeen, readAgentNotifications,
} from '../../lib/server/agentNotifications';

export const config = { api: { bodyParser: { sizeLimit: '2kb' } } };

function parseCursor(value: string | string[] | undefined, pattern: RegExp) {
  if (value === undefined) return { value: undefined };
  if (value === '-') return { value: null };
  return typeof value === 'string' && pattern.test(value) ? { value } : null;
}

export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  res.setHeader('Cache-Control', 'private, no-store');
  if (req.method !== 'GET' && req.method !== 'PATCH') {
    res.setHeader('Allow', 'GET, PATCH');
    return res.status(405).json({ error: 'Method not allowed.' });
  }
  const session = await getSessionFromRequest(req);
  if (!session) return res.status(401).json({ error: 'Sign in to see agent notifications.' });

  try {
    if (req.method === 'GET') {
      if (req.query.unread === '1') {
        const unreadCount = await countUnreadAgentNotifications(session.email);
        return res.status(200).json({ unread: unreadCount > 0, unreadCount });
      }
      const threads = parseCursor(req.query.threads, FEED_CURSOR);
      if (!threads) return res.status(400).json({ error: 'Invalid notification cursor.' });
      return res.status(200).json(await readAgentNotifications(session.email, { threads: threads.value }));
    }

    if (req.headers['content-type']?.split(';', 1)[0].trim().toLowerCase() !== 'application/json') {
      return res.status(415).json({ error: 'Expected JSON.' });
    }
    const { viewedThrough } = req.body ?? {};
    if (!Number.isSafeInteger(viewedThrough) || viewedThrough <= 0) {
      return res.status(400).json({ error: 'Invalid inbox read marker.' });
    }
    await markAgentNotificationsSeen(session.email, viewedThrough);
    return res.status(200).json({ ok: true });
  } catch {
    console.error('[agent-notifications] Request failed');
    return res.status(503).json({ error: 'Couldn’t load or save agent notifications. Please try again.' });
  }
}
