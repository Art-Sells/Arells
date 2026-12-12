import type { NextApiRequest, NextApiResponse } from 'next';
import { getSessionFromRequest } from '../../../lib/auth/session';
import { resolveAppOrigin } from '../../../lib/auth/origin';
import { normalizeAlienPhotoAsset } from '../../../lib/server/alienPhoto';
import {
  attachCheckoutSession,
  createPendingCredit,
  findPaidUnusedCredit,
} from '../../../lib/server/characterGenerationCredit';
import { getStripe, stripePriceCharacterGenerationOrThrow } from '../../../lib/server/stripe';

function sanitizeReturnPath(raw: unknown): string {
  if (typeof raw !== 'string') return '/';
  const path = raw.trim();
  if (!path.startsWith('/') || path.startsWith('//') || path.includes('://')) return '/';
  if (path.length > 200) return '/';
  return path;
}

/** Asset pages sunsettled — post-pay success returns Home. */
const POST_PAYMENT_PATH = '/';

const handler = async (req: NextApiRequest, res: NextApiResponse) => {
  if (req.method !== 'POST') {
    return res.status(405).json({ error: 'Method not allowed' });
  }

  const session = await getSessionFromRequest(req);
  if (!session?.email) {
    return res.status(401).json({ error: 'Unauthorized' });
  }

  const assetId = normalizeAlienPhotoAsset(req.body?.assetId || req.body?.asset);
  if (!assetId) {
    return res.status(400).json({ error: 'Unsupported asset' });
  }

  const cancelPath = sanitizeReturnPath(req.body?.returnPath);

  try {
    const existing = await findPaidUnusedCredit(session.email, assetId);
    if (existing) {
      return res.status(200).json({
        alreadyPaid: true,
        creditId: existing.creditId,
        url: null,
      });
    }

    const origin = resolveAppOrigin(req.headers.origin, req.body?.origin, {
      host: req.headers.host,
      forwardedHost: req.headers['x-forwarded-host'] as string | undefined,
      forwardedProto: req.headers['x-forwarded-proto'] as string | undefined,
    });

    const credit = await createPendingCredit({
      email: session.email,
      assetId,
    });

    const successPath = POST_PAYMENT_PATH;
    const stripe = getStripe();
    const price = stripePriceCharacterGenerationOrThrow();
    const successJoin = successPath.includes('?') ? '&' : '?';
    const cancelJoin = cancelPath.includes('?') ? '&' : '?';

    // Explicit false: account default can keep Managed Payments on (Sold through Link),
    // which Stripe hosts only on checkout.stripe.com — not billing.arells.com.
    const checkout = await stripe.checkout.sessions.create({
      mode: 'payment',
      line_items: [{ price, quantity: 1 }],
      customer_email: session.email,
      client_reference_id: credit.creditId,
      metadata: {
        creditId: credit.creditId,
        email: session.email,
        assetId,
        product: 'character_generation',
        successPath,
      },
      managed_payments: { enabled: false },
      success_url: `${origin}${successPath}${successJoin}cg_checkout=success&session_id={CHECKOUT_SESSION_ID}`,
      cancel_url: `${origin}${cancelPath}${cancelJoin}cg_checkout=cancel`,
    } as Parameters<typeof stripe.checkout.sessions.create>[0]);

    if (!checkout.url) {
      return res.status(500).json({ error: 'Checkout session missing URL' });
    }

    await attachCheckoutSession(session.email, credit.creditId, checkout.id);

    // Use Stripe's session.url as-is. With a Ready + switched Checkout custom domain,
    // Stripe returns https://billing.arells.com/c/pay/... — never rewrite the host.
    return res.status(200).json({
      alreadyPaid: false,
      creditId: credit.creditId,
      url: checkout.url,
      sessionId: checkout.id,
    });
  } catch (err) {
    console.error('create-checkout', err);
    return res.status(500).json({ error: 'Could not start checkout' });
  }
};

export default handler;
