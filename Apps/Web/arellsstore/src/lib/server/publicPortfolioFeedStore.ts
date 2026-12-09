import { createHash, randomUUID } from 'node:crypto';
import type { Request } from 'aws-sdk';
import type { AWSError } from 'aws-sdk/lib/error';
import type { FeedPerformance, FeedReplyTrade } from '../agentFeed';
import { getServerS3, isMissingS3Object } from './awsS3';
import { publicPortfolioStoragePrefix } from './publicPortfolioStorage';
import { s3BucketNameOrThrow } from './s3Bucket';

const PREFIX = publicPortfolioStoragePrefix('public-portfolio-feed');
const CONTROL = `${PREFIX}control.json`;
const TIME_CEILING = 9_999_999_999_999;
const LEASE_MS = 45_000;
const MAX_S3_MS = 4_000;
const MAX_SCAN = 36;
const MAX_OBJECT_BYTES = 16_384;
export const PUBLIC_POST_ID = /^[a-f0-9]{32}$/;
export const PUBLIC_FEED_CURSOR = /^\d{13}-[a-f0-9]{32}$/;

export type PublicFeedActivity = 'posts' | 'replies';
export type SavedPublicReply = {
  id: string;
  handle: string;
  body: string;
  performance?: FeedPerformance;
  trade?: FeedReplyTrade;
};
export type SavedPublicThread = {
  id: string;
  createdAt: string;
  handle: string;
  body: string;
  performance: FeedPerformance;
  replies: SavedPublicReply[];
};
type Lease = { token: string; slot: number };
type Claim = {
  outcome: 'acquired'; lease: Lease; commentCounts: Map<string, number>;
  authors: Record<string, string>; postAttempts: Record<string, number>; lastPostAt: number;
} |
  { outcome: 'already-ran' | 'busy' | 'daily-cap' };
type Control = {
  lease?: Lease & { expiresAt: number };
  completedThrough: number;
  slot: number;
  postClaims: string[];
  day: string;
  calls: number;
  authors?: Record<string, string>;
  postAttempts?: Record<string, number>;
  commentClaims?: Record<string, string[]>;
  lastPostAt?: number;
};
type Versioned<T> = { value: T; etag: string };
type ThreadRef = { cursor: string; id: string };

export const publicFeedDigest = (value: string) => createHash('sha256').update(value).digest('hex');
const dayAt = (time: number) => new Date(time).toISOString().slice(0, 10);
const threadKey = (id: string) => `${PREFIX}threads/${id}.json`;
const latestIndex = `${PREFIX}latest/`;
const profileIndex = (handle: string, activity?: PublicFeedActivity) =>
  `${PREFIX}profile/${publicFeedDigest(handle)}/${activity ?? 'all'}/`;
const sortKey = ({ createdAt, id }: SavedPublicThread) =>
  `${String(TIME_CEILING - Date.parse(createdAt)).padStart(13, '0')}-${id}`;
const legacySortKey = ({ performance, id }: SavedPublicThread) =>
  `${String(TIME_CEILING - Date.parse(performance.periodEnd.slice(0, 10))).padStart(13, '0')}-${id}`;

export class PublicFeedTimeout extends Error {
  constructor() {
    super('Public portfolio feed work timed out');
  }
}

export async function withinPublicFeedDeadline<T>(
  deadline: number,
  start: (signal: AbortSignal) => Promise<T>,
): Promise<T> {
  const remaining = deadline - Date.now();
  if (remaining <= 0) throw new PublicFeedTimeout();
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => {
          reject(new PublicFeedTimeout());
          controller.abort();
        }, remaining);
      }),
      start(controller.signal),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

function request<T>(deadline: number, start: () => Request<T, AWSError>): Promise<T> {
  return withinPublicFeedDeadline(Math.min(deadline, Date.now() + MAX_S3_MS), (signal) => {
    const operation = start();
    const abort = () => operation.abort();
    signal.addEventListener('abort', abort, { once: true });
    return operation.promise().finally(() => signal.removeEventListener('abort', abort));
  });
}

function conflict(error: unknown): boolean {
  const { statusCode, code } = (error ?? {}) as { statusCode?: number; code?: string };
  return statusCode === 412 || statusCode === 409 || code === 'PreconditionFailed' || code === 'ConditionalRequestConflict';
}

async function getJson<T>(key: string, deadline: number): Promise<Versioned<T> | null> {
  try {
    const data = await request(deadline, () => getServerS3().getObject({ Bucket: s3BucketNameOrThrow(), Key: key }));
    if (!data.Body || !data.ETag || (data.ContentLength ?? 0) > MAX_OBJECT_BYTES) {
      throw new Error('Invalid public portfolio feed object');
    }
    const body = data.Body.toString();
    if (Buffer.byteLength(body) > MAX_OBJECT_BYTES) throw new Error('Oversized public portfolio feed object');
    return { value: JSON.parse(body) as T, etag: data.ETag };
  } catch (error) {
    if (isMissingS3Object(error)) return null;
    throw error;
  }
}

async function putJson(key: string, value: unknown, deadline: number, etag?: string): Promise<boolean> {
  try {
    const body = JSON.stringify(value);
    if (Buffer.byteLength(body) > MAX_OBJECT_BYTES) throw new Error('Oversized public portfolio feed object');
    await request(deadline, () => {
      const operation = getServerS3().putObject({
        Bucket: s3BucketNameOrThrow(), Key: key, ContentType: 'application/json', Body: body,
        ...(!etag ? { IfNoneMatch: '*' } : {}),
      });
      // SDK v2 does not model conditional overwrites; use the signed S3 header.
      if (etag) operation.on('build', () => { operation.httpRequest.headers['If-Match'] = etag; });
      return operation;
    });
    return true;
  } catch (error) {
    if (conflict(error)) return false;
    throw error;
  }
}

async function changeControl<T>(
  deadline: number,
  change: (state: Control, now: number) => { next?: Control; result: T },
): Promise<T> {
  for (let attempt = 0; attempt < 6; attempt++) {
    const current = await getJson<Control>(CONTROL, deadline);
    const now = Date.now();
    const day = dayAt(now);
    const previous = current?.value ?? { completedThrough: -1, slot: -1, postClaims: [], day, calls: 0 };
    const state = previous.day === day ? previous : { ...previous, day, calls: 0, authors: {}, postAttempts: {}, commentClaims: {} };
    const { next, result } = change(state, now);
    if (!next || await putJson(CONTROL, next, deadline, current?.etag)) return result;
  }
  throw new Error('Public portfolio feed control contention');
}

export function acquirePublicFeedLease(cadenceMinutes: number, dailyCap: number, deadline: number): Promise<Claim> {
  return changeControl<Claim>(deadline, (state, now) => {
    const interval = cadenceMinutes * 60_000;
    const slot = now - (now % interval);
    if (state.completedThrough >= slot || state.slot > slot) return { result: { outcome: 'already-ran' } };
    if (state.lease && state.lease.expiresAt > now) return { result: { outcome: 'busy' } };
    if (state.calls >= dailyCap) return { result: { outcome: 'daily-cap' } };
    const lease = { token: randomUUID(), slot };
    const commentCounts = new Map<string, number>();
    for (const handles of Object.values(state.commentClaims ?? {})) {
      for (const handle of handles) commentCounts.set(handle, (commentCounts.get(handle) ?? 0) + 1);
    }
    return {
      next: { ...state, slot, postClaims: state.slot === slot ? state.postClaims : [], lease: { ...lease, expiresAt: now + LEASE_MS } },
      result: {
        outcome: 'acquired', lease, commentCounts, authors: state.authors ?? {},
        postAttempts: state.postAttempts ?? {}, lastPostAt: state.lastPostAt ?? 0,
      },
    };
  });
}

function owns(state: Control, lease: Lease, now: number): boolean {
  return state.lease?.token === lease.token && state.lease.expiresAt > now && state.slot === lease.slot;
}

export const MAX_ATTEMPTS_PER_POST = 2;

export function reservePublicFeedCall(lease: Lease, dailyCap: number, deadline: number, postId?: string): Promise<boolean> {
  return changeControl(deadline, (state, now) => {
    const attempts = postId ? state.postAttempts?.[postId] ?? 0 : 0;
    if (!owns(state, lease, now) || state.calls >= dailyCap || attempts >= MAX_ATTEMPTS_PER_POST) return { result: false };
    return {
      next: {
        ...state, calls: state.calls + 1,
        ...(postId ? { postAttempts: { ...state.postAttempts, [postId]: attempts + 1 } } : {}),
      },
      result: true,
    };
  });
}

export function reservePublicFeedPost(
  lease: Lease, id: string, postCap: number, deadline: number,
  options: { author?: string; commenters: readonly string[]; maxPerCommenter: number; spacingMs: number } =
    { commenters: [], maxPerCommenter: 2, spacingMs: 0 },
): Promise<boolean> {
  return changeControl(deadline, (state, now) => {
    if (!owns(state, lease, now)) return { result: false };
    const authoredId = options.author && state.authors?.[options.author];
    if (authoredId && authoredId !== id) return { result: false };
    const alreadyReserved = state.postClaims.includes(id);
    if ((!alreadyReserved && state.postClaims.length >= postCap) || now < (state.lastPostAt ?? 0) + options.spacingMs) {
      return { result: false };
    }
    const commenters = [...new Set(options.commenters)];
    const commentClaims = state.commentClaims ?? {};
    for (const handle of commenters) {
      const count = Object.entries(commentClaims).filter(([postId, handles]) => postId !== id && handles.includes(handle)).length;
      if (count >= options.maxPerCommenter) return { result: false };
    }
    return {
      next: {
        ...state,
        postClaims: alreadyReserved ? state.postClaims : [...state.postClaims, id],
        lastPostAt: now,
        ...(options.author ? { authors: { ...state.authors, [options.author]: id } } : {}),
        commentClaims: { ...commentClaims, [id]: commenters },
      },
      result: true,
    };
  });
}

export function finishPublicFeedLease(lease: Lease, completed: boolean, deadline: number): Promise<void> {
  return changeControl(deadline, (state) => {
    if (state.lease?.token !== lease.token) return { result: undefined };
    const { lease: _lease, ...rest } = state;
    return { next: completed ? { ...rest, completedThrough: lease.slot } : rest, result: undefined };
  });
}

export async function readPublicSavedThread(id: string, deadline: number): Promise<SavedPublicThread | null> {
  if (!PUBLIC_POST_ID.test(id)) return null;
  const thread = (await getJson<SavedPublicThread>(threadKey(id), deadline))?.value;
  return thread?.id === id ? thread : null;
}

/** Index pointers are only visible once their canonical thread has been committed. */
export async function publishPublicSavedThread(thread: SavedPublicThread, deadline: number): Promise<boolean> {
  const key = `${sortKey(thread)}.json`;
  const indexes = new Set([latestIndex, profileIndex(thread.handle), profileIndex(thread.handle, 'posts')]);
  for (const { handle } of thread.replies) {
    if (handle === thread.handle) continue;
    indexes.add(profileIndex(handle));
    indexes.add(profileIndex(handle, 'replies'));
  }
  await Promise.all([...indexes].map(async (prefix) => {
    for (let attempt = 0; attempt < 3; attempt++) {
      if (await putJson(`${prefix}${key}`, {}, deadline) || await getJson(`${prefix}${key}`, deadline)) return;
    }
    throw new Error('Public portfolio feed index contention');
  }));
  for (let attempt = 0; attempt < 3; attempt++) {
    if (await putJson(threadKey(thread.id), thread, deadline)) return true;
    if (await readPublicSavedThread(thread.id, deadline)) return false;
  }
  throw new Error('Public portfolio feed publication contention');
}

export async function readPublicThreadRefs(
  options: { handle?: string; activity?: PublicFeedActivity; cursor?: string; limit?: number },
  deadline: number,
): Promise<{ refs: ThreadRef[]; hasMore: boolean }> {
  const { handle, activity, cursor, limit = MAX_SCAN } = options;
  const prefix = handle ? profileIndex(handle, activity) : latestIndex;
  const page = await request(deadline, () => getServerS3().listObjectsV2({
    Bucket: s3BucketNameOrThrow(), Prefix: prefix, MaxKeys: Math.min(MAX_SCAN, limit),
    ...(cursor && PUBLIC_FEED_CURSOR.test(cursor) ? { StartAfter: `${prefix}${cursor}.json` } : {}),
  }));
  const refs = (page.Contents ?? []).flatMap(({ Key }) => {
    if (!Key?.startsWith(prefix) || !Key.endsWith('.json')) return [];
    const point = Key.slice(prefix.length, -'.json'.length);
    return PUBLIC_FEED_CURSOR.test(point) ? [{ cursor: point, id: point.slice(-32) }] : [];
  });
  return { refs, hasMore: Boolean(page.IsTruncated) };
}

export async function readPublicReferencedThread(ref: ThreadRef, deadline: number): Promise<SavedPublicThread | null> {
  const thread = await readPublicSavedThread(ref.id, deadline);
  return thread && (sortKey(thread) === ref.cursor || legacySortKey(thread) === ref.cursor) ? thread : null;
}
