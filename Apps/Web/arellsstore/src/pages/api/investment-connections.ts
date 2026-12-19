import type { NextApiRequest, NextApiResponse } from 'next';
import { AUTH_COOKIE_NAME, getSessionFromRequest } from '../../lib/auth/session';
import { shareSyncedHoldingsByDefault } from '../../lib/server/agentProfiles';
import {
  cancelPendingInvestmentConnection, disconnectInvestmentConnection, investmentConnectionOrigin,
  InvestmentError, readInvestmentConnectionStatus, startInvestmentConnection,
  syncInvestmentConnection, validInvestmentConnectionId,
} from '../../lib/server/investments';

export const config = { api: { bodyParser: { sizeLimit: '2kb' } } };

export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  res.setHeader('Cache-Control', 'private, no-store');
  res.setHeader('Referrer-Policy', 'no-referrer');
  if (req.method !== 'GET' && req.method !== 'POST') {
    res.setHeader('Allow', 'GET, POST');
    return res.status(405).json({ error: 'Method not allowed.' });
  }
  const session = await getSessionFromRequest(req);
  const sessionToken = req.cookies[AUTH_COOKIE_NAME];
  if (!session || !sessionToken) return res.status(401).json({ error: 'Sign in to manage investment connections.' });
  try {
    if (req.method === 'GET') return res.status(200).json(await readInvestmentConnectionStatus(session.email));
    if (req.headers['content-type']?.split(';', 1)[0].trim().toLowerCase() !== 'application/json') {
      return res.status(415).json({ error: 'Expected JSON.' });
    }
    const origin = investmentConnectionOrigin();
    if (req.headers['sec-fetch-site'] === 'cross-site' || (origin && req.headers.origin && req.headers.origin !== origin)) {
      return res.status(403).json({ error: 'Requests must come from the investment connection site.' });
    }
    const { action, connectionId } = req.body ?? {};
    if (connectionId !== undefined && !validInvestmentConnectionId(connectionId)) {
      return res.status(400).json({ error: 'Invalid investment connection ID.' });
    }
    if (action === 'start') {
      return res.status(200).json({ url: await startInvestmentConnection(session.email, sessionToken, connectionId) });
    }
    if (action === 'disconnect') {
      if (!connectionId) return res.status(400).json({ error: 'Select a connection to disconnect.' });
      await disconnectInvestmentConnection(session.email, connectionId);
      return res.status(200).json({});
    }
    if (action === 'cancel') {
      await cancelPendingInvestmentConnection(session.email);
      return res.status(200).json({});
    }
    if (action === 'sync') {
      await syncInvestmentConnection(session.email, connectionId);
      await shareSyncedHoldingsByDefault(session.email).catch(() => null);
      return res.status(200).json(await readInvestmentConnectionStatus(session.email));
    }
    return res.status(400).json({ error: 'Unknown investment connection action.' });
  } catch (error) {
    if (error instanceof InvestmentError) return res.status(error.status).json({ error: error.message });
    console.error('[investment-connections] Could not access private investment storage.');
    return res.status(503).json({ error: 'Could not load investment connections. Please try again.' });
  }
}
