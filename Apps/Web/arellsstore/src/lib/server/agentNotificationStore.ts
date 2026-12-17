import { createHash } from 'node:crypto';
import { getServerS3, isMissingS3Object } from './awsS3';
import { publicPortfolioStoragePrefix } from './publicPortfolioStorage';
import { s3BucketNameOrThrow } from './s3Bucket';

export type NotificationScope = { source: 'account' | 'local'; id: string };

function inbox(scope: NotificationScope) {
  const root = process.env.NODE_ENV === 'development'
    ? `${publicPortfolioStoragePrefix('public-portfolio-feed')}notifications/`
    : 'ACF/agent-feed/v1/notifications/';
  const owner = createHash('sha256').update(scope.id).digest('hex');
  return `${root}${scope.source}/${owner}/`;
}

// Keep the read marker outside the former response list so it cannot change inbox pagination.
const seenKey = (scope: NotificationScope) => `${inbox(scope).slice(0, -1)}.seen.json`;

function isConflict(error: unknown) {
  const { statusCode, code } = error as { statusCode?: number; code?: string };
  return statusCode === 412 || statusCode === 409 || code === 'PreconditionFailed' || code === 'ConditionalRequestConflict';
}

async function readSeen(scope: NotificationScope) {
  try {
    const data = await getServerS3().getObject({ Bucket: s3BucketNameOrThrow(), Key: seenKey(scope) }).promise();
    const seenThrough = data.Body && JSON.parse(data.Body.toString());
    if (!data.ETag || !Number.isSafeInteger(seenThrough) || seenThrough < 0) throw new Error('Invalid inbox read marker.');
    return { seenThrough: seenThrough as number, etag: data.ETag };
  } catch (error) {
    if (isMissingS3Object(error)) return null;
    throw error;
  }
}

export async function readInboxSeenThrough(scope: NotificationScope) {
  return (await readSeen(scope))?.seenThrough ?? 0;
}

export async function markInboxSeenThrough(scope: NotificationScope, viewedThrough: number) {
  for (let attempt = 0; attempt < 4; attempt++) {
    const current = await readSeen(scope);
    if (current && current.seenThrough >= viewedThrough) return;
    const request = getServerS3().putObject({
      Bucket: s3BucketNameOrThrow(), Key: seenKey(scope),
      ContentType: 'application/json', Body: JSON.stringify(viewedThrough),
      ...(!current ? { IfNoneMatch: '*' } : {}),
    });
    if (current) request.on('build', () => { request.httpRequest.headers['If-Match'] = current.etag; });
    try {
      await request.promise();
      return;
    } catch (error) {
      if (!isConflict(error)) throw error;
    }
  }
  throw new Error('Inbox read marker contention.');
}
