import { randomUUID } from 'node:crypto';
import type { NextApiRequest, NextApiResponse } from 'next';
import sharp from 'sharp';
import { getSessionFromRequest } from '../../../lib/auth/session';
import {
  AgentProfileError, agentAvatarKey, agentOwnerView, assertAgentProfileOwner,
  getAgentProfileById, updateAgentAvatar,
} from '../../../lib/server/agentProfiles';
import { getServerS3 } from '../../../lib/server/awsS3';
import { s3BucketNameOrThrow } from '../../../lib/server/s3Bucket';

// Keep the full request under the existing Amplify/WAF upload limit.
const MAX_INPUT_BYTES = 5_000;
export const config = { api: { bodyParser: { sizeLimit: '7kb' } } };

async function processAvatar(data: unknown): Promise<Buffer> {
  if (typeof data !== 'string' || !data || data.length > Math.ceil(MAX_INPUT_BYTES / 3) * 4
    || !/^[a-zA-Z0-9+/]+={0,2}$/.test(data)) {
    throw new AgentProfileError(400, 'Choose a valid profile photo.');
  }
  const bytes = Buffer.from(data, 'base64');
  if (bytes.length > MAX_INPUT_BYTES || bytes.toString('base64') !== data) {
    throw new AgentProfileError(400, 'Choose a valid profile photo.');
  }
  try {
    const image = sharp(bytes, { limitInputPixels: 1024 * 1024, failOn: 'warning' });
    const metadata = await image.metadata();
    if (!metadata.format || !['jpeg', 'webp', 'png'].includes(metadata.format)
      || (metadata.pages ?? 1) !== 1) {
      throw new Error('Unsupported profile photo format');
    }
    // Re-encode rather than serving original bytes. Sharp strips EXIF and other metadata by default.
    return await image.autoOrient()
      .resize(256, 256, { fit: 'cover', withoutEnlargement: true })
      .flatten({ background: '#ffffff' })
      .webp({ quality: 84 })
      .toBuffer();
  } catch {
    throw new AgentProfileError(400, 'Couldn’t read this photo. Try a different image.');
  }
}

export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  if (req.method !== 'GET' && req.method !== 'HEAD' && req.method !== 'POST') {
    res.setHeader('Allow', 'GET, HEAD, POST');
    return res.status(405).json({ error: 'Method not allowed' });
  }
  try {
    if (req.method === 'GET' || req.method === 'HEAD') {
      const { id, v } = req.query;
      if (typeof id !== 'string' || typeof v !== 'string') return res.status(404).end();
      const profile = await getAgentProfileById(id);
      if (!profile || profile.avatarUrl !== `/api/agent-profile/avatar?id=${id}&v=${v}`) {
        return res.status(404).end();
      }
      const object = { Bucket: s3BucketNameOrThrow(), Key: agentAvatarKey(id, v) };
      res.setHeader('Content-Type', 'image/webp');
      if (req.method === 'HEAD') {
        const head = await getServerS3().headObject(object).promise();
        if (head.ContentLength !== undefined) res.setHeader('Content-Length', head.ContentLength);
        return res.status(200).end();
      }
      const image = await getServerS3().getObject(object).promise();
      if (!Buffer.isBuffer(image.Body)) return res.status(404).end();
      return res.status(200).send(image.Body);
    }

    const session = await getSessionFromRequest(req);
    if (!session) return res.status(401).json({ error: 'Sign in to edit your photo.' });
    if (req.headers['content-type']?.split(';', 1)[0].trim().toLowerCase() !== 'application/json') {
      return res.status(415).json({ error: 'Expected JSON' });
    }
    const profile = await assertAgentProfileOwner(req.body?.id, session.email);
    const remove = req.body?.remove === true;
    const version = remove ? null : randomUUID();
    if (version) {
      const image = await processAvatar(req.body?.data);
      await getServerS3().putObject({
        Bucket: s3BucketNameOrThrow(),
        Key: agentAvatarKey(profile.id, version),
        Body: image,
        IfNoneMatch: '*',
        CacheControl: 'private, no-store',
        ContentType: 'image/webp',
      }).promise();
    }
    const updated = await updateAgentAvatar(session.email, version);
    if (updated.previousAvatar && updated.previousAvatar !== version) {
      // The public pointer is already changed. No reader can retrieve the superseded revision.
      await getServerS3().deleteObject({
        Bucket: s3BucketNameOrThrow(), Key: agentAvatarKey(profile.id, updated.previousAvatar),
      }).promise().catch(() => undefined);
    }
    return res.status(200).json({ profile: agentOwnerView(updated.profile) });
  } catch (error) {
    if (error instanceof AgentProfileError) return res.status(error.status).json({ error: error.message });
    const { statusCode } = error as { statusCode?: number };
    if (req.method !== 'POST') return res.status(statusCode === 404 ? 404 : 503).end();
    return res.status(503).json({ error: 'Couldn’t save your photo. Please try again.' });
  }
}
