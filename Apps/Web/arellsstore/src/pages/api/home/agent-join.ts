import { createHash } from 'node:crypto';
import type { NextApiRequest, NextApiResponse } from 'next';
import { EMAIL_RE, normalizeEmail } from '../../../lib/auth/normalize';
import { getServerS3 } from '../../../lib/server/awsS3';
import { s3BucketNameOrThrow } from '../../../lib/server/s3Bucket';

export const config = { api: { bodyParser: { sizeLimit: '2kb' } } };

export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  res.setHeader('Cache-Control', 'no-store');
  if (req.method !== 'POST') {
    res.setHeader('Allow', 'POST');
    return res.status(405).json({ error: 'Method not allowed' });
  }
  if (req.headers['content-type']?.split(';', 1)[0].trim().toLowerCase() !== 'application/json') {
    return res.status(415).json({ error: 'Expected JSON' });
  }

  const raw = req.body?.email;
  const email = typeof raw === 'string' ? normalizeEmail(raw) : '';
  if (email.length > 254 || !EMAIL_RE.test(email) || /[\u0000-\u001f\u007f]/.test(email)) {
    return res.status(400).json({ error: 'Please enter a valid email address.' });
  }

  const id = createHash('sha256').update(email).digest('hex');
  try {
    await getServerS3().putObject({
      Bucket: s3BucketNameOrThrow(),
      Key: `interestedusers/${id}.json`,
      Body: JSON.stringify({ email, createdAt: new Date().toISOString() }),
      ContentType: 'application/json',
      // The bucket owns the object; no public ACL. Atomically preserve the first submission.
      IfNoneMatch: '*',
    }).promise();
  } catch (error) {
    const failure = error as { statusCode?: number };
    if (failure.statusCode !== 412) {
      console.error('[agent-join] S3 write failed', failure.statusCode ?? 'unknown');
      return res.status(503).json({ error: 'Couldn’t save your email. Please try again.' });
    }
  }

  return res.status(200).json({ ok: true });
}
