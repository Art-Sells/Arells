import type { NextApiRequest, NextApiResponse } from 'next';
import { getServerS3, isMissingS3Object } from '../../lib/server/awsS3';
import {
  isPublicPortfolioAvatarId, publicPortfolioAvatarKey,
} from '../../lib/server/publicPortfolios/avatars';
import { s3BucketNameOrThrow } from '../../lib/server/s3Bucket';

const IMMUTABLE_CACHE = 'public, max-age=31536000, immutable';

export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    res.setHeader('Allow', 'GET, HEAD');
    return res.status(405).json({ error: 'Method not allowed' });
  }
  const { id } = req.query;
  if (typeof id !== 'string' || !isPublicPortfolioAvatarId(id)) {
    res.setHeader('Cache-Control', 'no-store');
    return res.status(404).end();
  }
  const object = { Bucket: s3BucketNameOrThrow(), Key: publicPortfolioAvatarKey(id) };
  try {
    if (req.method === 'HEAD') {
      const head = await getServerS3().headObject(object).promise();
      res.setHeader('Content-Type', 'image/webp');
      res.setHeader('Cache-Control', IMMUTABLE_CACHE);
      if (head.ContentLength !== undefined) res.setHeader('Content-Length', head.ContentLength);
      return res.status(200).end();
    }
    const image = await getServerS3().getObject(object).promise();
    if (!Buffer.isBuffer(image.Body)) {
      res.setHeader('Cache-Control', 'no-store');
      return res.status(404).end();
    }
    res.setHeader('Content-Type', 'image/webp');
    res.setHeader('Cache-Control', IMMUTABLE_CACHE);
    return res.status(200).send(image.Body);
  } catch (error) {
    res.setHeader('Cache-Control', 'no-store');
    return res.status(isMissingS3Object(error) ? 404 : 503).end();
  }
}
