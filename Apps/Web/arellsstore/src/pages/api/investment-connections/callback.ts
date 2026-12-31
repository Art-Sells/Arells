import type { NextApiRequest, NextApiResponse } from 'next';
import { AUTH_COOKIE_NAME, getSessionFromRequest } from '../../../lib/auth/session';
import { INVESTMENT_CONNECTION_MESSAGE } from '../../../lib/investmentConnectionPortal';
import { shareSyncedHoldingsByDefault } from '../../../lib/server/agentProfiles';
import { completeInvestmentConnection, investmentConnectionOrigin, InvestmentError } from '../../../lib/server/investments';

const one = (value: string | string[] | undefined) => typeof value === 'string' ? value : undefined;

function returnPage(result: string, targetOrigin: string) {
  // Popup return: notify the opener (and BroadcastChannel if COOP severed opener) and close.
  return `<!DOCTYPE html>
<html lang="en">
<head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Connection</title></head>
<body style="background:#0a0a0a;color:#fff;font-family:Arial,sans-serif;">
<script>
(function () {
  var result = ${JSON.stringify(result)};
  var target = ${JSON.stringify(targetOrigin)} || window.location.origin;
  var source = ${JSON.stringify(INVESTMENT_CONNECTION_MESSAGE)};
  var notified = false;
  try {
    if (typeof BroadcastChannel === 'function') {
      var ch = new BroadcastChannel(source);
      ch.postMessage({ source: source, result: result });
      ch.close();
      notified = true;
    }
  } catch (e) {}
  try {
    if (window.opener && !window.opener.closed) {
      window.opener.postMessage({ source: source, result: result }, target);
      notified = true;
    }
  } catch (e) {}
  var isPopup = Boolean(window.opener) || window.name === 'arells-investment-connection';
  if (isPopup) {
    try { window.close(); } catch (e) {}
    document.body.textContent = 'You can close this window.';
    return;
  }
  location.replace('/?investmentConnection=' + encodeURIComponent(result));
})();
</script>
</body>
</html>`;
}

export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  res.setHeader('Cache-Control', 'private, no-store');
  res.setHeader('Referrer-Policy', 'no-referrer');
  if (req.method !== 'GET') {
    res.setHeader('Allow', 'GET');
    return res.status(405).json({ error: 'Method not allowed.' });
  }

  const origin = investmentConnectionOrigin() ?? '';
  const send = (result: string) => {
    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    return res.status(200).send(returnPage(result, origin || (typeof req.headers.origin === 'string' ? req.headers.origin : '')));
  };

  const session = await getSessionFromRequest(req);
  const sessionToken = req.cookies[AUTH_COOKIE_NAME];
  if (!session || !sessionToken) return send('signin');

  try {
    const result = await completeInvestmentConnection(
      session.email, sessionToken, one(req.query.state) ?? '', one(req.query.status), one(req.query.connection_id),
    );
    if (result === 'connected') {
      await shareSyncedHoldingsByDefault(session.email).catch(() => null);
    }
    return send(result);
  } catch (error) {
    const result = error instanceof InvestmentError && error.status === 409 ? 'busy' : 'error';
    if (!(error instanceof InvestmentError)) console.error('[investment-connections] Could not verify the portal return.');
    return send(result);
  }
}
