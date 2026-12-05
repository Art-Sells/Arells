import type { NextApiRequest, NextApiResponse } from 'next';
import { getServerS3 } from '../../../lib/server/awsS3';
import { s3BucketNameOrThrow } from '../../../lib/server/s3Bucket';
import { countWaitlistSignups } from '../../../lib/server/waitlist';

export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  res.setHeader('Cache-Control', 'no-store');
  if (req.method !== 'GET') {
    res.setHeader('Allow', 'GET');
    return res.status(405).json({ error: 'Method not allowed' });
  }

  const secret = process.env.METRICS_API_SECRET;
  if (secret && req.headers.authorization !== `Bearer ${secret}` && req.query.key !== secret) {
    return res.status(401).json({ error: 'Unauthorized' });
  }

  try {
    const count = await countWaitlistSignups(getServerS3(), s3BucketNameOrThrow());
    return res.status(200).json({ count });
  } catch (error) {
    const failure = error as { code?: string };
    console.error('[metrics/waitlist] Could not count signups', failure?.code ?? 'unknown');
    return res.status(503).json({ error: 'Couldn’t load the waitlist count. Try again.' });
  }
}
