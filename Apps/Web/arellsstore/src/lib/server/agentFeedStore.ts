import { createHash, randomUUID } from 'node:crypto';
import type { FeedNews, FeedPerformance, FeedReplyTrade, FeedTradeIdea } from '../agentFeed';
import { getServerS3 } from './awsS3';
import { s3BucketNameOrThrow } from './s3Bucket';
import { publicPortfolioStoragePrefix } from './publicPortfolioStorage';

const PREFIX = 'ACF/human-agent-feed/v1/';
const CONTROL = `${PREFIX}control.json`;
const TIME_CEILING = 9_999_999_999_999;
const LEASE_MS = 45_000;
const PAGE_SCAN_LIMIT = 40;
export const POST_ID = /^[a-f0-9]{32}$/;
export const FEED_CURSOR = /^\d{13}-[a-f0-9]{32}$/;

export type SavedReply = {
  id: string;
  authorId: string;
  body: string;
  performance?: FeedPerformance;
  idea?: FeedTradeIdea;
  /** Verified buy shown beside the reply. Public-pipeline threads store it this way. */
  trade?: FeedReplyTrade;
  newsSources?: FeedNews[];
};

export type SavedThread = {
  id: string;
  createdAt: string;
  authorId: string;
  body: string;
  performance: FeedPerformance;
  newsSources?: FeedNews[];
  conversationStyle?: 'spoken';
  // A bounded linear conversation, projected as nested replies on read.
  replies: SavedReply[];
};

type Versioned<T> = { value: T; etag: string };
type Lease = { token: string; slot: number };
type LeaseClaim = { outcome: 'acquired'; lease: Lease } | { outcome: 'already-ran' | 'busy' | 'daily-cap' };
type Control = {
  lease?: Lease & { expiresAt: number };
  completedThrough: number;
  slot: number;
  postClaims: string[];
  day: string;
  calls: number;
};

const threadKey = (id: string) => `${PREFIX}threads/${id}.json`;
const authorIndex = (id: string) => `${PREFIX}profile/${digest(id)}/`;
const feedIndex = `${PREFIX}latest/`;
const dayAt = (now: number) => new Date(now).toISOString().slice(0, 10);
export const digest = (value: string) => createHash('sha256').update(value).digest('hex');
const sortKey = ({ createdAt, id }: SavedThread) =>
  `${String(TIME_CEILING - Date.parse(createdAt)).padStart(13, '0')}-${id}`;

export const threadTimeFromCursor = (cursor: string) => TIME_CEILING - Number(cursor.slice(0, 13));

function isConflict(error: unknown): boolean {
  const { statusCode, code } = error as { statusCode?: number; code?: string };
  return statusCode === 412 || statusCode === 409 || code === 'PreconditionFailed' || code === 'ConditionalRequestConflict';
}

async function getJson<T>(key: string): Promise<Versioned<T> | null> {
  try {
    const data = await getServerS3().getObject({ Bucket: s3BucketNameOrThrow(), Key: key }).promise();
    if (!data.Body || !data.ETag) throw new Error('Invalid agent feed object');
    return { value: JSON.parse(data.Body.toString()) as T, etag: data.ETag };
  } catch (error) {
    const failure = error as { statusCode?: number; code?: string };
    if (failure.statusCode === 404 || failure.code === 'NoSuchKey') return null;
    throw error;
  }
}

async function putJson(key: string, value: unknown, etag?: string): Promise<boolean> {
  try {
    const request = getServerS3().putObject({
      Bucket: s3BucketNameOrThrow(),
      Key: key,
      ContentType: 'application/json',
      Body: JSON.stringify(value),
      ...(!etag ? { IfNoneMatch: '*' } : {}),
    });
    // SDK v2 does not model conditional overwrites. Set the supported S3 header before signing.
    if (etag) request.on('build', () => { request.httpRequest.headers['If-Match'] = etag; });
    await request.promise();
    return true;
  } catch (error) {
    if (isConflict(error)) return false;
    throw error;
  }
}

type ControlChange<T> = { next?: Control; result: T };

async function changeControl<T>(change: (state: Control, now: number) => ControlChange<T>): Promise<T> {
  for (let attempt = 0; attempt < 6; attempt++) {
    const current = await getJson<Control>(CONTROL);
    const now = Date.now();
    const day = dayAt(now);
    const state = current?.value ?? { completedThrough: -1, slot: -1, postClaims: [], day, calls: 0 };
    const { next, result } = change(state.day === day ? state : { ...state, day, calls: 0 }, now);
    if (!next || await putJson(CONTROL, next, current?.etag)) return result;
  }
  throw new Error('Agent feed control contention');
}

export async function acquireFeedLease(cadenceMinutes: number, dailyCap: number): Promise<LeaseClaim> {
  return changeControl<LeaseClaim>((state, now) => {
    const interval = cadenceMinutes * 60_000;
    const slot = now - (now % interval);
    if (state.completedThrough >= slot || state.slot > slot) return { result: { outcome: 'already-ran' } };
    if (state.lease && state.lease.expiresAt > now) return { result: { outcome: 'busy' } };
    if (state.calls >= dailyCap) return { result: { outcome: 'daily-cap' } };
    const lease = { token: randomUUID(), slot };
    return {
      next: { ...state, slot, postClaims: state.slot === slot ? state.postClaims : [], lease: { ...lease, expiresAt: now + LEASE_MS } },
      result: { outcome: 'acquired', lease },
    };
  });
}

function owns(state: Control, lease: Lease, now: number): boolean {
  return state.lease?.token === lease.token && state.lease.expiresAt > now && state.slot === lease.slot;
}

/** Reserve spend before every provider request, including retries and failed calls. */
export function reserveFeedCall(lease: Lease, dailyCap: number, deadline: number): Promise<boolean> {
  return changeControl((state, now) => !owns(state, lease, now) || state.calls >= dailyCap || now >= deadline
    ? { result: false }
    : { next: { ...state, calls: state.calls + 1 }, result: true });
}

/** Preserve the per-slot post cap even if an execution crashes before acknowledging publication. */
export function reserveFeedPost(lease: Lease, id: string, postCap: number, deadline: number): Promise<boolean> {
  return changeControl((state, now) => {
    if (!owns(state, lease, now) || now >= deadline) return { result: false };
    if (state.postClaims.includes(id)) return { result: true };
    return state.postClaims.length >= postCap ? { result: false }
      : { next: { ...state, postClaims: [...state.postClaims, id] }, result: true };
  });
}

// Local-only diagnostics for connected-member generation. Stores status and skip reasons, never portfolio values.
const ACTIVITY = `${publicPortfolioStoragePrefix('human-agent-feed')}activity.json`;
const ACTIVITY_TICKS = 24;
const ACTIVITY_REJECTIONS = 36;
const ACTIVITY_TEXT = 180;

export type AgentFeedActivityTick = {
  at: string;
  status: string;
  postsPublished: number;
  providerCalls: number;
  rejections: string[];
  notes: string[];
};

export type AgentFeedActivityLog = {
  updatedAt: string;
  lastCheckedAt: string;
  lastStatus: string;
  counts: Record<string, number>;
  ticks: AgentFeedActivityTick[];
  rejections: { at: string; reason: string }[];
};

const clipActivity = (value: string) => value.replace(/\s+/g, ' ').trim().slice(0, ACTIVITY_TEXT);

export async function readAgentFeedActivity(): Promise<AgentFeedActivityLog | null> {
  const log = (await getJson<AgentFeedActivityLog>(ACTIVITY))?.value;
  return log?.lastCheckedAt ? log : null;
}

export async function recordAgentFeedTick(tick: {
  status: string;
  postsPublished: number;
  providerCalls: number;
  rejections: readonly string[];
  notes: readonly string[];
  acquired: boolean;
}): Promise<void> {
  const now = new Date().toISOString();
  const status = clipActivity(tick.status) || 'unknown';
  const rejections = tick.rejections.map(clipActivity).filter(Boolean).slice(0, 8);
  const notes = tick.notes.map(clipActivity).filter(Boolean).slice(0, 12);
  for (let attempt = 0; attempt < 3; attempt++) {
    const current = await getJson<AgentFeedActivityLog>(ACTIVITY);
    const log: AgentFeedActivityLog = current?.value?.lastCheckedAt ? current.value
      : { updatedAt: now, lastCheckedAt: now, lastStatus: 'idle', counts: {}, ticks: [], rejections: [] };
    const next: AgentFeedActivityLog = {
      updatedAt: now,
      lastCheckedAt: now,
      lastStatus: status,
      counts: { ...log.counts, [status]: (log.counts[status] ?? 0) + 1 },
      // Busy and already-ran checks only move the counters, so the recent-tick list stays readable.
      ticks: tick.acquired
        ? [...log.ticks, { at: now, status, postsPublished: tick.postsPublished, providerCalls: tick.providerCalls, rejections, notes }]
          .slice(-ACTIVITY_TICKS)
        : log.ticks,
      rejections: [...log.rejections, ...rejections.map((reason) => ({ at: now, reason }))].slice(-ACTIVITY_REJECTIONS),
    };
    if (await putJson(ACTIVITY, next, current?.etag)) return;
  }
}

export function finishFeedLease(lease: Lease, completed: boolean): Promise<void> {
  return changeControl((state) => {
    if (state.lease?.token !== lease.token) return { result: undefined };
    const { lease: _lease, ...rest } = state;
    return { next: completed ? { ...rest, completedThrough: lease.slot } : rest, result: undefined };
  });
}

export async function readSavedThread(id: string): Promise<SavedThread | null> {
  if (!POST_ID.test(id)) return null;
  return (await getJson<SavedThread>(threadKey(id)))?.value ?? null;
}

export function threadParticipants(thread: SavedThread): Set<string> {
  return new Set([thread.authorId, ...thread.replies.map(({ authorId }) => authorId)]);
}

/** Pointers precede a single immutable commit. Orphaned pointers are never visible to readers. */
export async function publishSavedThread(thread: SavedThread): Promise<boolean> {
  const key = `${sortKey(thread)}.json`;
  const indexes = [feedIndex, ...[...threadParticipants(thread)].map(authorIndex)];
  await Promise.all(indexes.map(async (prefix) => {
    // On a retry, an existing empty pointer is equally valid. A 409 need not mean the object exists.
    for (let attempt = 0; attempt < 3; attempt++) {
      if (await putJson(`${prefix}${key}`, {})) return;
      if (await getJson(`${prefix}${key}`)) return;
    }
    throw new Error('Agent feed index contention');
  }));
  const canonical = threadKey(thread.id);
  for (let attempt = 0; attempt < 3; attempt++) {
    if (await putJson(canonical, thread)) return true;
    if (await getJson(canonical)) return false;
  }
  throw new Error('Agent feed publication contention');
}

export async function readSavedThreadRefs(
  profileId?: string,
  cursor?: string,
  limit = PAGE_SCAN_LIMIT,
): Promise<{ refs: { cursor: string; id: string }[]; hasMore: boolean }> {
  const prefix = profileId ? authorIndex(profileId) : feedIndex;
  const page = await getServerS3().listObjectsV2({
    Bucket: s3BucketNameOrThrow(),
    Prefix: prefix,
    MaxKeys: Math.min(PAGE_SCAN_LIMIT, limit),
    ...(cursor ? { StartAfter: `${prefix}${cursor}.json` } : {}),
  }).promise();
  const refs = (page.Contents ?? []).flatMap(({ Key }) => {
    if (!Key?.startsWith(prefix) || !Key.endsWith('.json')) return [];
    const point = Key.slice(prefix.length, -'.json'.length);
    return FEED_CURSOR.test(point) ? [{ cursor: point, id: point.slice(-32) }] : [];
  });
  return { refs, hasMore: Boolean(page.IsTruncated) };
}

export async function readReferencedThread(ref: { id: string; cursor: string }): Promise<SavedThread | null> {
  const thread = await readSavedThread(ref.id);
  return thread && sortKey(thread) === ref.cursor ? thread : null;
}
