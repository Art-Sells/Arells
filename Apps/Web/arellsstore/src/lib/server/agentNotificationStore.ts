import { createHash } from 'node:crypto';
import type { SuggestionAnswer } from '../agentNotifications';
import { getServerS3, isMissingS3Object } from './awsS3';
import { publicPortfolioStoragePrefix } from './publicPortfolioStorage';
import { s3BucketNameOrThrow } from './s3Bucket';

const TIME_CEILING = 9_999_999_999_999;
const RESPONSE_LIMIT = 12;
export const RESPONSE_CURSOR = /^\d{13}-[a-f0-9]{32}-[a-f0-9]{32}$/;
export type NotificationScope = { source: 'account' | 'local'; id: string };
export type SuggestionReference = { postId: string; replyId: string; createdAt: string };
type Response = { recipientId: string; answer: SuggestionAnswer; respondedAt: string };

function inbox(scope: NotificationScope) {
  const root = process.env.NODE_ENV === 'development'
    ? `${publicPortfolioStoragePrefix('public-portfolio-feed')}notifications/`
    : 'ACF/agent-feed/v1/notifications/';
  const owner = createHash('sha256').update(scope.id).digest('hex');
  return `${root}${scope.source}/${owner}/`;
}

// Keep the read marker outside the response list so it cannot change inbox pagination.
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

function responseId({ postId, replyId, createdAt }: SuggestionReference) {
  return `${String(TIME_CEILING - Date.parse(createdAt)).padStart(13, '0')}-${postId}-${replyId}`;
}

function refFromId(id: string) {
  const [, postId, replyId] = id.split('-');
  return { postId, replyId };
}

async function readResponseKey(key: string): Promise<Response | null> {
  try {
    const data = await getServerS3().getObject({ Bucket: s3BucketNameOrThrow(), Key: key }).promise();
    if (!data.Body) throw new Error('Empty agent notification response.');
    const response = JSON.parse(data.Body.toString()) as Response;
    if (typeof response?.recipientId !== 'string' || (response.answer !== 'yes' && response.answer !== 'no') ||
      typeof response.respondedAt !== 'string' || !Number.isFinite(Date.parse(response.respondedAt))) {
      throw new Error('Invalid agent notification response.');
    }
    return response;
  } catch (error) {
    if (isMissingS3Object(error)) return null;
    throw error;
  }
}

export function readSuggestionResponse(suggester: NotificationScope, ref: SuggestionReference) {
  return readResponseKey(`${inbox(suggester)}${responseId(ref)}.json`);
}

/** One canonical write dismisses the prompt and records Yes/No for the peer’s inbox. */
export async function saveSuggestionResponse(
  suggester: NotificationScope, ref: SuggestionReference, recipientId: string, answer: SuggestionAnswer,
): Promise<SuggestionAnswer> {
  const key = `${inbox(suggester)}${responseId(ref)}.json`;
  const value: Response = { recipientId, answer, respondedAt: new Date().toISOString() };
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      await getServerS3().putObject({
        Bucket: s3BucketNameOrThrow(), Key: key, IfNoneMatch: '*',
        ContentType: 'application/json', Body: JSON.stringify(value),
      }).promise();
      return answer;
    } catch (error) {
      if (!isConflict(error)) throw error;
      const prior = await readResponseKey(key);
      if (prior?.recipientId === recipientId) return prior.answer;
      if (prior) throw new Error('Agent notification recipient mismatch.');
    }
  }
  throw new Error('Agent notification response contention.');
}

export async function listSuggestionAgreements(scope: NotificationScope, cursor?: string, unreadAfter?: number) {
  const prefix = inbox(scope);
  const limit = unreadAfter ? 100 : RESPONSE_LIMIT;
  const batch = unreadAfter ? 100 : RESPONSE_LIMIT;
  // Responses are indexed by discussion date. Use the object's write time to skip old reads.
  const after = unreadAfter ?? 0;
  const second = Math.floor(after / 1000) * 1000;
  const entries: ({ postId: string; replyId: string } & Response)[] = [];
  let startAfter = cursor ? `${prefix}${cursor}.json` : undefined;

  // Skip private No responses so they do not crowd Yes agreements off the page.
  while (entries.length < limit) {
    const page = await getServerS3().listObjectsV2({
      Bucket: s3BucketNameOrThrow(), Prefix: prefix, MaxKeys: batch,
      ...(startAfter ? { StartAfter: startAfter } : {}),
    }).promise();
    const candidates = (page.Contents ?? []).flatMap(({ Key, LastModified }) => {
      if (!Key?.startsWith(prefix) || !Key.endsWith('.json')) return [];
      const id = Key.slice(prefix.length, -5);
      return RESPONSE_CURSOR.test(id) ? [{ id, LastModified }] : [];
    });
    if (!candidates.length) break;

    for (let index = 0; index < candidates.length; index++) {
      const { id, LastModified } = candidates[index]!;
      if (LastModified && LastModified.getTime() < second) continue;
      const response = await readResponseKey(`${prefix}${id}.json`);
      if (!response || response.answer !== 'yes') continue;
      if (unreadAfter && !(Date.parse(response.respondedAt) > after)) continue;
      entries.push({ ...refFromId(id), ...response });
      if (entries.length >= limit) {
        // More keys remain after this Yes — either later on this page or on a following page.
        return {
          entries,
          next: index + 1 < candidates.length || page.IsTruncated ? id : null,
        };
      }
    }
    if (!page.IsTruncated) break;
    startAfter = `${prefix}${candidates.at(-1)!.id}.json`;
  }

  return { entries, next: null };
}
