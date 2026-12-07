import type { NextApiRequest, NextApiResponse } from 'next';
import { AUTH_COOKIE_NAME, getSessionFromRequest } from '../../../lib/auth/session';
import { completeInvestmentConnection, InvestmentError } from '../../../lib/server/investments';

const one = (value: string | string[] | undefined) => typeof value === 'string' ? value : undefined;

export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  res.setHeader('Cache-Control', 'private, no-store');
  res.setHeader('Referrer-Policy', 'no-referrer');
  if (req.method !== 'GET') {
    res.setHeader('Allow', 'GET');
    return res.status(405).json({ error: 'Method not allowed.' });
  }
  const session = await getSessionFromRequest(req);
  const sessionToken = req.cookies[AUTH_COOKIE_NAME];
  if (!session || !sessionToken) return res.redirect(303, '/?investmentConnection=signin');

  try {
    const result = await completeInvestmentConnection(
      session.email, sessionToken, one(req.query.state) ?? '', one(req.query.status), one(req.query.connection_id),
    );
    return res.redirect(303, `/?investmentConnection=${result}`);
  } catch (error) {
    const result = error instanceof InvestmentError && error.status === 409 ? 'busy' : 'error';
    if (!(error instanceof InvestmentError)) console.error('[investment-connections] Could not verify the portal return.');
    return res.redirect(303, `/?investmentConnection=${result}`);
  }
}
