import type { NextApiRequest, NextApiResponse } from 'next';
import { sendContactEmail } from '../../lib/auth/sendContactEmail';

export const config = { api: { bodyParser: { sizeLimit: '8kb' } } };

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

function one(value: unknown) {
  return typeof value === 'string' ? value.trim() : '';
}

export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  res.setHeader('Cache-Control', 'private, no-store');
  if (req.method !== 'POST') {
    res.setHeader('Allow', 'POST');
    return res.status(405).json({ error: 'Method not allowed.' });
  }

  const email = one(req.body?.email);
  const title = one(req.body?.title);
  const message = one(req.body?.message);

  if (!email || !EMAIL.test(email)) {
    return res.status(400).json({ error: 'Enter a valid email.', code: 'INVALID_EMAIL' });
  }
  if (!title || title.length > 120) {
    return res.status(400).json({ error: 'Enter a title (up to 120 characters).', code: 'REQUIRED_FIELD' });
  }
  if (!message || message.length > 4000) {
    return res.status(400).json({ error: 'Enter a message (up to 4000 characters).', code: 'REQUIRED_FIELD' });
  }

  const result = await sendContactEmail({ fromEmail: email, title, message });
  if (!result.sent && result.skippedReason !== 'AUTH_EMAIL_DISABLED') {
    return res.status(503).json({ error: 'Couldn’t send your message. Please try again.', code: 'SEND_FAILED' });
  }
  // Dev with AUTH_EMAIL_DISABLED still returns ok so the UI success path can be tested.
  return res.status(200).json({ ok: true });
}
