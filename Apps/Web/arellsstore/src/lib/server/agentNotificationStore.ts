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

/** One canonical write both dismisses the prompt and makes a Yes visible to the suggester. */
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
      const { statusCode, code } = error as { statusCode?: number; code?: string };
      if (statusCode !== 412 && statusCode !== 409 && code !== 'PreconditionFailed' &&
        code !== 'ConditionalRequestConflict') throw error;
      const prior = await readResponseKey(key);
      if (prior?.recipientId === recipientId) return prior.answer;
      if (prior) throw new Error('Agent notification recipient mismatch.');
    }
  }
  throw new Error('Agent notification response contention.');
}

export async function listSuggestionAgreements(scope: NotificationScope, cursor?: string) {
  const prefix = inbox(scope);
  const page = await getServerS3().listObjectsV2({
    Bucket: s3BucketNameOrThrow(), Prefix: prefix, MaxKeys: RESPONSE_LIMIT,
    ...(cursor ? { StartAfter: `${prefix}${cursor}.json` } : {}),
  }).promise();
  const ids = (page.Contents ?? []).flatMap(({ Key }) => {
    if (!Key?.startsWith(prefix) || !Key.endsWith('.json')) return [];
    const id = Key.slice(prefix.length, -5);
    return RESPONSE_CURSOR.test(id) ? [id] : [];
  });
  const entries = await Promise.all(ids.map(async (id) => {
    const response = await readResponseKey(`${prefix}${id}.json`);
    return response?.answer === 'yes' ? { ...refFromId(id), ...response } : null;
  }));
  return { entries: entries.filter((entry) => entry !== null), next: page.IsTruncated ? ids.at(-1) ?? null : null };
}
