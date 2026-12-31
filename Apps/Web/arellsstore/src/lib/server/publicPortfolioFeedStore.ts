import { createHash, randomInt, randomUUID } from 'node:crypto';
import type { Request } from 'aws-sdk';
import type { AWSError } from 'aws-sdk/lib/error';
import type { FeedNews, FeedPerformance, FeedReplyTrade } from '../agentFeed';
import { getServerS3, isMissingS3Object } from './awsS3';
import { publicPortfolioStoragePrefix } from './publicPortfolioStorage';
import { s3BucketNameOrThrow } from './s3Bucket';

const PREFIX = publicPortfolioStoragePrefix('public-agent-feed');
const PUBLISHED_PREFIX = publicPortfolioStoragePrefix('public-agent-feed', 'published');
const CONTROL = `${PREFIX}control.json`;
const TIME_CEILING = 9_999_999_999_999;
const LEASE_MS = 80_000;
const DRAFT_WINDOW = 5;
const MAX_S3_MS = 4_000;
const MAX_SCAN = 36;
const MAX_OBJECT_BYTES = 16_384;
// Control tracks daily post/comment claims across 700+ public agents (~120–160 KB/day).
const MAX_CONTROL_BYTES = 512 * 1024;
export const PUBLIC_POST_ID = /^[a-f0-9]{32}$/;
export const PUBLIC_FEED_CURSOR = /^\d{13}-[a-f0-9]{32}$/;

export type PublicFeedActivity = 'posts' | 'replies';
export type PublicFeedConversationStyle = 'spoken';
export type SavedPublicReply = {
  id: string;
  handle: string;
  body: string;
  createdAt?: string;
  performance?: FeedPerformance;
  trade?: FeedReplyTrade;
  newsSources?: FeedNews[];
};
export type SavedPublicThread = {
  id: string;
  createdAt: string;
  handle: string;
  body: string;
  performance: FeedPerformance;
  news?: FeedNews;
  newsSources?: FeedNews[];
  draftAngle?: string;
  conversationStyle?: PublicFeedConversationStyle;
  replies: SavedPublicReply[];
};
type Lease = { token: string; slot: number };
type MixKind = 'loss' | 'gain';
type PostResult = MixKind | 'flat';
type Mix = { kind: MixKind; remaining: number; lossTarget: number; gainTarget: number };
/** The ETag, if present, is an abandoned canonical version this reservation may replace. */
type PendingPost = { id: string; result: PostResult; etag?: string };
type ThreadObject = SavedPublicThread | { id?: never; abandoned: string };
type Claim = {
  outcome: 'acquired'; lease: Lease; commentCounts: Map<string, number>;
  claimedCommenters: Record<string, string[]>;
  authors: Record<string, string>; postAttempts: Record<string, number>; lastPostAt: number; canGenerate: boolean;
  postRetryAt: Record<string, number>;
  mix: MixKind;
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
  postRetryAt?: Record<string, number>;
  retryRevision?: string;
  commentClaims?: Record<string, string[]>;
  lastPostAt?: number;
  mix?: Mix;
  pendingPost?: PendingPost;
};
type Versioned<T> = { value: T; etag: string };
type ThreadRef = { cursor: string; id: string };

export const publicFeedDigest = (value: string) => createHash('sha256').update(value).digest('hex');
const dayAt = (time: number) => new Date(time).toISOString().slice(0, 10);
const threadKey = (id: string) => `${PREFIX}threads/${id}.json`;
const recentDraftsKey = `${PREFIX}drafts/recent.json`;
const pendingDraftKey = (id: string, style?: PublicFeedConversationStyle) =>
  `${PREFIX}drafts/pending/${style === 'spoken' ? 'spoken/' : ''}${id}.json`;
const activityKey = `${PREFIX}drafts/activity.json`;
const ACTIVITY_TICKS = 24;
const ACTIVITY_REJECTIONS = 36;
const ACTIVITY_TEXT = 180;
export type PublicFeedReviewDraft = {
  id: string;
  opener: string;
  returns: string;
  ask: string;
  suggest: string;
  thanks?: string;
};
export type PendingPublicFeedDraft = {
  id: string;
  opener?: string;
  openerMoves?: string[];
  firstComment?: string;
  question?: string;
  suggestion?: string;
  thanks?: string;
  decisionMoves?: string[];
  angle?: string;
  conversationStyle?: PublicFeedConversationStyle;
  tradeKey?: string;
};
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

function maxBytesForKey(key: string): number {
  return key === CONTROL ? MAX_CONTROL_BYTES : MAX_OBJECT_BYTES;
}

async function getJson<T>(key: string, deadline: number): Promise<Versioned<T> | null> {
  const maxBytes = maxBytesForKey(key);
  try {
    const data = await request(deadline, () => getServerS3().getObject({ Bucket: s3BucketNameOrThrow(), Key: key }));
    if (!data.Body || !data.ETag || (data.ContentLength ?? 0) > maxBytes) {
      throw new Error('Invalid public portfolio feed object');
    }
    const body = data.Body.toString();
    if (Buffer.byteLength(body) > maxBytes) throw new Error('Oversized public portfolio feed object');
    return { value: JSON.parse(body) as T, etag: data.ETag };
  } catch (error) {
    if (isMissingS3Object(error)) return null;
    throw error;
  }
}

async function putJson(key: string, value: unknown, deadline: number, etag?: string): Promise<boolean> {
  const maxBytes = maxBytesForKey(key);
  try {
    const body = JSON.stringify(value);
    if (Buffer.byteLength(body) > maxBytes) throw new Error('Oversized public portfolio feed object');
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
  change: (state: Control, now: number) => { next?: Control; result: T } | Promise<{ next?: Control; result: T }>,
): Promise<T> {
  for (let attempt = 0; attempt < 6; attempt++) {
    const current = await getJson<Control>(CONTROL, deadline);
    const now = Date.now();
    const day = dayAt(now);
    const previous = current?.value ?? { completedThrough: -1, slot: -1, postClaims: [], day, calls: 0 };
    const state = previous.day === day ? previous :
      { ...previous, day, calls: 0, authors: {}, postAttempts: {}, postRetryAt: {}, commentClaims: {} };
    const { next, result } = await change(state, now);
    if (!next || await putJson(CONTROL, next, deadline, current?.etag)) return result;
  }
  throw new Error('Public portfolio feed control contention');
}

function newMix(previous?: Mix): Mix {
  const lossTargets = [2, 3, 4, 5].filter((size) => size !== previous?.lossTarget);
  const lossTarget = lossTargets[randomInt(lossTargets.length)];
  const gainTarget = previous ? 3 - previous.gainTarget : randomInt(1, 3);
  return { kind: 'loss', remaining: lossTarget, lossTarget, gainTarget };
}

function advanceMix(mix: Mix): Mix {
  if (mix.remaining > 1) return { ...mix, remaining: mix.remaining - 1 };
  return mix.kind === 'loss' ? { ...mix, kind: 'gain', remaining: mix.gainTarget } : newMix(mix);
}

function threadResult(thread: SavedPublicThread): PostResult {
  const change = thread.performance.changePercent;
  return change < 0 ? 'loss' : change > 0 ? 'gain' : 'flat';
}

/** Reconcile the canonical object before dropping the pending reservation from control. */
async function reconcileMix(mix: Mix, pending: PendingPost, deadline: number): Promise<Mix> {
  const key = threadKey(pending.id);
  for (let attempt = 0; attempt < 3; attempt++) {
    const current = await getJson<ThreadObject>(key, deadline);
    const thread = current?.value;
    if (thread?.id !== undefined) {
      if (thread.id !== pending.id) throw new Error('Invalid public portfolio feed thread');
      return pending.result === mix.kind && threadResult(thread) === mix.kind ? advanceMix(mix) : mix;
    }
    if (current?.etag !== pending.etag) return mix; // Another reconciliation already fenced this attempt.
    // Both publication and abandonment must replace the same S3 version. A PUT that
    // arrives late after an abort/lease handoff cannot commit past this marker.
    if (await putJson(key, { abandoned: randomUUID() }, deadline, pending.etag)) return mix;
  }
  throw new Error('Public portfolio feed reconciliation contention');
}

export function acquirePublicFeedLease(
  cadenceMinutes: number, dailyCap: number, deadline: number,
  options: { allowReplyOnly?: boolean; intervalMs?: number; retryRevision?: string } = {},
): Promise<Claim> {
  return changeControl<Claim>(deadline, async (state, now) => {
    const interval = options.intervalMs ?? cadenceMinutes * 60_000;
    const slot = now - (now % interval);
    if (state.completedThrough >= slot || state.slot > slot) return { result: { outcome: 'already-ran' } };
    if (state.lease && state.lease.expiresAt > now) return { result: { outcome: 'busy' } };
    const canGenerate = state.calls < dailyCap;
    if (!canGenerate && !options.allowReplyOnly) return { result: { outcome: 'daily-cap' } };
    // A changed local writer gets fresh per-draft attempts, not a fresh day of calls or post reservations.
    const newRevision = options.retryRevision !== undefined && options.retryRevision !== state.retryRevision;
    const postAttempts = newRevision ? {} : state.postAttempts ?? {};
    const postRetryAt = newRevision ? {} : state.postRetryAt ?? {};
    const { pendingPost, ...rest } = state;
    let mix = state.mix ?? newMix();
    if (pendingPost) mix = await reconcileMix(mix, pendingPost, deadline);
    const lease = { token: randomUUID(), slot };
    const commentCounts = new Map<string, number>();
    for (const handles of Object.values(state.commentClaims ?? {})) {
      for (const handle of handles) commentCounts.set(handle, (commentCounts.get(handle) ?? 0) + 1);
    }
    return {
      next: {
        ...rest, mix, slot, postClaims: state.slot === slot ? state.postClaims : [],
        ...(newRevision && {
          retryRevision: options.retryRevision, postAttempts, postRetryAt,
          // Local writers bump retryRevision to clear exhausted draft cooldowns and the burned daily call count.
          ...(process.env.NODE_ENV === 'development' ? { calls: 0 } : {}),
        }),
        lease: { ...lease, expiresAt: Date.now() + LEASE_MS },
      },
      result: {
        outcome: 'acquired', lease, commentCounts, authors: state.authors ?? {},
        claimedCommenters: state.commentClaims ?? {},
        postAttempts, postRetryAt, lastPostAt: state.lastPostAt ?? 0, canGenerate,
        mix: mix.kind,
      },
    };
  });
}

function owns(state: Control, lease: Lease, now: number): boolean {
  return state.lease?.token === lease.token && state.lease.expiresAt > now && state.slot === lease.slot;
}

export const DRAFT_ATTEMPTS_PER_BURST = 8;
export const DRAFT_RETRY_COOLDOWN_MS = 60_000;

export function reservePublicFeedCall(lease: Lease, dailyCap: number, deadline: number, postId?: string): Promise<boolean> {
  return changeControl(deadline, (state, now) => {
    const attempts = postId ? (state.postAttempts?.[postId] ?? 0) + 1 : 0;
    if (!owns(state, lease, now) || state.calls >= dailyCap || (postId && (state.postRetryAt?.[postId] ?? 0) > now)) {
      return { result: false };
    }
    return {
      next: {
        ...state, calls: state.calls + 1,
        ...(postId && { postAttempts: { ...state.postAttempts, [postId]: attempts } }),
        // Fence the cooldown along with the call reservation so a restart or competing lease cannot bypass it.
        ...(postId && attempts % DRAFT_ATTEMPTS_PER_BURST === 0 && {
          postRetryAt: { ...state.postRetryAt, [postId]: now + DRAFT_RETRY_COOLDOWN_MS },
        }),
      },
      result: true,
    };
  });
}

export function reservePublicFeedPost(
  lease: Lease, id: string, postCap: number, deadline: number,
  options: { author?: string; commenters: readonly string[]; maxPerCommenter: number; spacingMs: number; result?: PostResult; allowMixFallback?: boolean } =
    { commenters: [], maxPerCommenter: 2, spacingMs: 0 },
): Promise<boolean> {
  return changeControl(deadline, async (state, now) => {
    if (!owns(state, lease, now)) return { result: false };
    const result = options.result;
    const pending = state.pendingPost;
    if (result !== undefined) {
      if (!PUBLIC_POST_ID.test(id) || (result !== 'flat' && result !== state.mix?.kind && !options.allowMixFallback)) {
        return { result: false };
      }
      if (pending) return { result: pending.id === id && pending.result === result };
    }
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
    const canonical = result === undefined ? null : await getJson<ThreadObject>(threadKey(id), deadline);
    if (canonical?.value?.id !== undefined || !owns(state, lease, Date.now())) return { result: false };
    return {
      next: {
        ...state,
        postClaims: alreadyReserved ? state.postClaims : [...state.postClaims, id],
        lastPostAt: now,
        ...(options.author ? { authors: { ...state.authors, [options.author]: id } } : {}),
        commentClaims: { ...commentClaims, [id]: commenters },
        ...(result === undefined ? {} : { pendingPost: { id, result, etag: canonical?.etag } }),
      },
      result: true,
    };
  });
}

export function settlePublicFeedPost(lease: Lease, deadline: number): Promise<MixKind> {
  let settling: PendingPost | undefined;
  return changeControl(deadline, async (state, now) => {
    const { pendingPost, ...rest } = state;
    const expiresAt = state.lease?.expiresAt ?? 0;
    const kind = state.mix?.kind ?? 'loss';
    if (!pendingPost || !state.mix || !owns(state, lease, now)) return { result: kind };
    // A CAS retry should not abandon a newer reservation made by the same lease.
    if (settling && (settling.id !== pendingPost.id || settling.etag !== pendingPost.etag)) return { result: kind };
    settling = pendingPost;
    const mix = await reconcileMix(state.mix, pendingPost, Math.min(deadline, expiresAt));
    return { next: { ...rest, mix }, result: mix.kind };
  });
}

export function finishPublicFeedLease(lease: Lease, completed: boolean, deadline: number): Promise<void> {
  return changeControl(deadline, (state) => {
    if (state.lease?.token !== lease.token) return { result: undefined };
    const { lease: _lease, ...rest } = state;
    return { next: completed ? { ...rest, completedThrough: lease.slot } : rest, result: undefined };
  });
}

export async function readPublicSavedThread(
  id: string, deadline: number, { fallbackToPublished = false } = {},
): Promise<SavedPublicThread | null> {
  if (!PUBLIC_POST_ID.test(id)) return null;
  const thread = (await getJson<ThreadObject>(threadKey(id), deadline))?.value;
  if (thread?.id === id) return thread;
  if (!fallbackToPublished || PREFIX === PUBLISHED_PREFIX) return null;
  const published = (await getJson<ThreadObject>(`${PUBLISHED_PREFIX}threads/${id}.json`, deadline))?.value;
  return published?.id === id ? published : null;
}

function peerIndexes(handle: string) {
  return [profileIndex(handle), profileIndex(handle, 'replies')];
}

async function ensureIndexes(key: string, indexes: Iterable<string>, deadline: number): Promise<void> {
  await Promise.all([...indexes].map(async (prefix) => {
    for (let attempt = 0; attempt < 3; attempt++) {
      if (await putJson(`${prefix}${key}`, {}, deadline) || await getJson(`${prefix}${key}`, deadline)) return;
    }
    throw new Error('Public portfolio feed index contention');
  }));
}

/** Index pointers are only visible once their canonical thread has been committed. */
export async function publishPublicSavedThread(thread: SavedPublicThread, deadline: number): Promise<boolean> {
  const control = (await getJson<Control>(CONTROL, deadline))?.value;
  const pending = control?.pendingPost?.id === thread.id ? control.pendingPost : undefined;
  const expiresAt = control?.lease?.expiresAt ?? 0;
  if (pending && (expiresAt <= Date.now() || pending.result !== threadResult(thread))) {
    throw new Error('Invalid public portfolio feed publication reservation');
  }
  const writeDeadline = pending ? Math.min(deadline, expiresAt) : deadline;
  const indexes = new Set([latestIndex, profileIndex(thread.handle), profileIndex(thread.handle, 'posts')]);
  for (const { handle } of thread.replies) {
    if (handle !== thread.handle) for (const prefix of peerIndexes(handle)) indexes.add(prefix);
  }
  await ensureIndexes(`${sortKey(thread)}.json`, indexes, writeDeadline);
  for (let attempt = 0; attempt < 3; attempt++) {
    if (await putJson(threadKey(thread.id), thread, writeDeadline, pending?.etag)) return true;
    const existing = (await getJson<ThreadObject>(threadKey(thread.id), writeDeadline))?.value;
    if (existing?.id === thread.id) return false;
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

async function putDraftJson(key: string, value: unknown, deadline: number): Promise<void> {
  const current = await getJson<unknown>(key, deadline);
  if (await putJson(key, value, deadline, current?.etag)) return;
  const latest = await getJson<unknown>(key, deadline);
  if (!await putJson(key, value, deadline, latest?.etag)) {
    throw new Error('Public portfolio feed draft contention');
  }
}

/** Hidden review drafts. Public feed reads never list this prefix. */
export async function readRecentPublicFeedDrafts(deadline: number): Promise<PublicFeedReviewDraft[]> {
  const drafts = (await getJson<PublicFeedReviewDraft[]>(recentDraftsKey, deadline))?.value;
  return Array.isArray(drafts) ? drafts.filter((draft) => draft?.id && draft.opener) : [];
}

export async function rememberPublicFeedReviewDraft(draft: PublicFeedReviewDraft, deadline: number): Promise<void> {
  const current = await readRecentPublicFeedDrafts(deadline);
  const next = [...current.filter((entry) => entry.id !== draft.id), draft];
  // Keep every draft until five exist, then keep the newest five.
  await putDraftJson(recentDraftsKey, next.length > DRAFT_WINDOW ? next.slice(-DRAFT_WINDOW) : next, deadline);
}

export async function readPendingPublicFeedDraft(
  id: string, deadline: number, style?: PublicFeedConversationStyle,
): Promise<PendingPublicFeedDraft | null> {
  if (!PUBLIC_POST_ID.test(id)) return null;
  const draft = (await getJson<PendingPublicFeedDraft>(pendingDraftKey(id, style), deadline))?.value;
  return draft?.id === id ? draft : null;
}

export async function writePendingPublicFeedDraft(draft: PendingPublicFeedDraft, deadline: number): Promise<void> {
  if (!PUBLIC_POST_ID.test(draft.id)) throw new Error('Invalid public portfolio feed draft');
  await putDraftJson(pendingDraftKey(draft.id, draft.conversationStyle), draft, deadline);
}

export async function clearPendingPublicFeedDraft(
  id: string, deadline: number, style?: PublicFeedConversationStyle,
): Promise<void> {
  if (!PUBLIC_POST_ID.test(id)) return;
  const key = pendingDraftKey(id, style);
  const current = await getJson<PendingPublicFeedDraft>(key, deadline);
  if (!current) return;
  await putJson(key, { id, opener: '' }, deadline, current.etag);
}

export type PublicFeedControlView = {
  day: string;
  calls: number;
  slot: number;
  completedThrough: number;
  authors: Record<string, string>;
  postAttempts: Record<string, number>;
  postRetryAt: Record<string, number>;
  retryRevision?: string;
  lastPostAt?: number;
  mix?: { kind: 'loss' | 'gain'; remaining: number; lossTarget: number; gainTarget: number };
  lease: { slot: number; expiresAt: number; active: boolean } | null;
};

export type PublicFeedActivityTick = {
  at: string;
  status: string;
  postsPublished: number;
  providerCalls: number;
  rejections: string[];
  notes: string[];
};

export type PublicFeedActivityLog = {
  updatedAt: string;
  lastCheckedAt: string;
  lastStatus: string;
  counts: Record<string, number>;
  ticks: PublicFeedActivityTick[];
  rejections: { at: string; reason: string }[];
};

const clipActivity = (value: string) => value.replace(/\s+/g, ' ').trim().slice(0, ACTIVITY_TEXT);

function emptyActivity(now: string): PublicFeedActivityLog {
  return { updatedAt: now, lastCheckedAt: now, lastStatus: 'idle', counts: {}, ticks: [], rejections: [] };
}

function trimActivity(log: PublicFeedActivityLog): PublicFeedActivityLog {
  const next = {
    ...log,
    ticks: log.ticks.slice(-ACTIVITY_TICKS),
    rejections: log.rejections.slice(-ACTIVITY_REJECTIONS),
  };
  while (Buffer.byteLength(JSON.stringify(next)) > MAX_OBJECT_BYTES - 256 && (next.ticks.length || next.rejections.length)) {
    if (next.ticks.length > 1) next.ticks.shift();
    else if (next.rejections.length) next.rejections.shift();
    else break;
  }
  return next;
}

/** Hidden worker log. Public feed reads never open this object. */
export async function readPublicFeedActivity(deadline: number): Promise<PublicFeedActivityLog | null> {
  const log = (await getJson<PublicFeedActivityLog>(activityKey, deadline))?.value;
  return log?.lastCheckedAt ? log : null;
}

export async function readPublicFeedControl(deadline: number): Promise<PublicFeedControlView | null> {
  const state = (await getJson<Control>(CONTROL, deadline))?.value;
  if (!state) return null;
  return {
    day: state.day,
    calls: state.calls,
    slot: state.slot,
    completedThrough: state.completedThrough,
    authors: state.authors ?? {},
    postAttempts: state.postAttempts ?? {},
    postRetryAt: state.postRetryAt ?? {},
    retryRevision: state.retryRevision,
    lastPostAt: state.lastPostAt,
    mix: state.mix,
    lease: state.lease
      ? { slot: state.lease.slot, expiresAt: state.lease.expiresAt, active: state.lease.expiresAt > Date.now() }
      : null,
  };
}

export async function recordPublicFeedTick(
  tick: {
    status: string;
    postsPublished?: number;
    providerCalls?: number;
    rejections?: readonly string[];
    notes?: readonly string[];
    acquired?: boolean;
  },
  deadline: number,
): Promise<void> {
  const now = new Date().toISOString();
  const current = await readPublicFeedActivity(deadline) ?? emptyActivity(now);
  const status = clipActivity(tick.status) || 'unknown';
  const rejections = (tick.rejections ?? []).map(clipActivity).filter(Boolean).slice(0, 8);
  const notes = (tick.notes ?? []).map(clipActivity).filter(Boolean).slice(0, 8);
  const next = trimActivity({
    updatedAt: now,
    lastCheckedAt: now,
    lastStatus: status,
    counts: { ...current.counts, [status]: (current.counts[status] ?? 0) + 1 },
    ticks: tick.acquired === false ? current.ticks : [...current.ticks, {
      at: now,
      status,
      postsPublished: tick.postsPublished ?? 0,
      providerCalls: tick.providerCalls ?? 0,
      rejections,
      notes,
    }],
    rejections: [
      ...current.rejections,
      ...rejections.map((reason) => ({ at: now, reason })),
    ],
  });
  await putDraftJson(activityKey, next, deadline);
}
