import { randomUUID } from 'node:crypto';
import { PORTFOLIO_RANGES, type PublicPortfolioSnapshot } from '../../publicPortfolio';
import { getServerS3, isMissingS3Object } from '../awsS3';
import { publicPortfolioStoragePrefix } from '../publicPortfolioStorage';
import { s3BucketNameOrThrow } from '../s3Bucket';
import { fundSnapshotNeedsDollars } from './fund';
import { HOUR } from './normalize';

function snapshotAddsFundDollars(current: PublicPortfolioSnapshot, next: PublicPortfolioSnapshot) {
  if (!fundSnapshotNeedsDollars(current)) return false;
  return PORTFOLIO_RANGES.some((range) => {
    const dollars = next.pnlUsd?.[range];
    return dollars != null && Number.isFinite(dollars);
  });
}

const PREFIX = publicPortfolioStoragePrefix('public-portfolios');
const CONTROL = `${PREFIX}control.json`;
// Hyperliquid's shared weight budget fits 4 accounts per tick; StockFit ETFs batch 24 per tick (safe under WAF).
const VAULT_CHUNK = 4;
const FUND_CHUNK = 24;
const COOLDOWN = 20_000;
const FUND_ONLY_COOLDOWN = 15_000;
const LEASE_DURATION = 45_000;
const ATTEMPTS_PER_HOUR = 3;
const MAX_PASS_AGE = 6 * HOUR;
const S3_TIMEOUT = 8_000;

type Versioned<T> = { value: T; etag: string };
type Budget = { attempts: number; done: boolean };
type Control = {
  slot: number;
  passStartedAt?: number;
  lastStartedAt: number;
  lease?: { token: string; expiresAt: number };
  budget: Record<string, Budget>;
  /** When each handle's snapshot last synced successfully. Lets status count fresh agents from this one object. */
  freshAt?: Record<string, number>;
};
type Saved = { slot: number; snapshot: PublicPortfolioSnapshot };
type Source = { storageId: string; profile: { handle: string } };
const latestKey = ({ profile, storageId }: Source) => `${PREFIX}${profile.handle}/${storageId}/latest.json`;
const slotKey = ({ profile, storageId }: Source, slot: number) => `${PREFIX}${profile.handle}/${storageId}/hourly/${slot}.json`;
type Claim = { status: 'claimed'; token: string; slot: number; handles: string[] };
type Skip = { status: 'busy' | 'cooled-down' | 'complete' | 'retry-exhausted' };

async function bounded<T>(request: { promise(): Promise<T>; abort(): unknown }): Promise<T> {
  const timer = setTimeout(() => request.abort(), S3_TIMEOUT);
  try {
    return await request.promise();
  } finally {
    clearTimeout(timer);
  }
}

async function get<T>(key: string): Promise<Versioned<T> | null> {
  try {
    const data = await bounded(getServerS3().getObject({ Bucket: s3BucketNameOrThrow(), Key: key }));
    if (!data.Body || !data.ETag) throw new Error('Public portfolios object missing body or version');
    return { value: JSON.parse(data.Body.toString()) as T, etag: data.ETag };
  } catch (error) {
    if (isMissingS3Object(error)) return null;
    throw error;
  }
}

async function put(key: string, value: unknown, etag?: string): Promise<boolean> {
  try {
    const request = getServerS3().putObject({
      Bucket: s3BucketNameOrThrow(),
      Key: key,
      ContentType: 'application/json',
      Body: JSON.stringify(value),
      ...(!etag ? { IfNoneMatch: '*' } : {}),
    });
    // The checked-in AWS SDK v2 model does not expose PUT If-Match.
    if (etag) request.on('build', () => { request.httpRequest.headers['If-Match'] = etag; });
    await bounded(request);
    return true;
  } catch (error) {
    const { statusCode, code } = (error ?? {}) as { statusCode?: number; code?: string };
    if (statusCode === 412 || statusCode === 409 || code === 'PreconditionFailed' || code === 'ConditionalRequestConflict') return false;
    throw error;
  }
}

type SyncTarget = string | { handle: string; kind: 'vault' | 'fund' };

export async function acquireSync(targets: readonly SyncTarget[]): Promise<Claim | Skip> {
  const entries = targets.map((target) => typeof target === 'string'
    ? { handle: target, kind: 'vault' as const }
    : target);
  const handles = entries.map((entry) => entry.handle);
  for (let attempt = 0; attempt < 4; attempt++) {
    const current = await get<Control>(CONTROL);
    const now = Date.now();
    const slot = now - (now % HOUR);
    const state = current?.value;
    if (state && (state.slot > slot || (state.lease && state.lease.expiresAt > now))) return { status: 'busy' };
    // Keep finishing an in-progress pass across UTC hour boundaries so tail accounts never starve,
    // but reset per-hour attempts on each new hour (so failed accounts never deadlock) and expire passes after 6h
    // so early accounts always refresh well inside MAX_SNAPSHOT_AGE.
    const prior = state?.budget ?? {};
    const priorPassStarted = state ? (state.passStartedAt ?? state.slot) : slot;
    const sameSlot = state?.slot === slot;
    const priorIncomplete = Boolean(
      state && state.slot < slot &&
      now - priorPassStarted < MAX_PASS_AGE &&
      handles.some((handle) => !prior[handle]?.done),
    );
    const budget: Record<string, Budget> = sameSlot
      ? prior
      : priorIncomplete
        ? Object.fromEntries(Object.entries(prior).filter(([, entry]) => entry.done))
        : {};
    const passStartedAt = sameSlot || priorIncomplete ? priorPassStarted : slot;
    // Agents marked done before freshAt existed (or before a pass rolled over) get the earliest time their
    // sync could have happened: the start of the pass that finished them. That is a conservative stamp.
    const freshAt: Record<string, number> = { ...(state?.freshAt ?? {}) };
    for (const [handle, entry] of Object.entries(prior)) {
      if (entry.done && freshAt[handle] === undefined) freshAt[handle] = priorPassStarted;
    }
    const pending = entries.filter(({ handle }) => !budget[handle]?.done);
    if (!pending.length) return { status: 'complete' };
    const eligible = pending.filter(({ handle }) => (budget[handle]?.attempts ?? 0) < ATTEMPTS_PER_HOUR);
    if (!eligible.length) return { status: 'retry-exhausted' };
    const byAttempts = (a: { handle: string }, b: { handle: string }) =>
      (budget[a.handle]?.attempts ?? 0) - (budget[b.handle]?.attempts ?? 0);
    const vaultBatch = eligible.filter((entry) => entry.kind === 'vault').sort(byAttempts).slice(0, VAULT_CHUNK);
    const fundBatch = eligible.filter((entry) => entry.kind === 'fund').sort(byAttempts).slice(0, FUND_CHUNK);
    // Hyperliquid shares a 1-minute IP weight budget, so vault batches wait COOLDOWN + LEASE_DURATION.
    // Once all vaults are done, pure StockFit ETF batches only need a short pause after the prior lease clears.
    const requiredCooldown = vaultBatch.length === 0 && !state?.lease ? FUND_ONLY_COOLDOWN : COOLDOWN + LEASE_DURATION;
    if (state && now - state.lastStartedAt < requiredCooldown) return { status: 'cooled-down' };
    const selection = [...vaultBatch, ...fundBatch].map((entry) => entry.handle);
    const token = randomUUID();
    const next: Control = {
      slot,
      passStartedAt,
      lastStartedAt: now,
      lease: { token, expiresAt: now + LEASE_DURATION },
      budget: { ...budget },
      freshAt,
    };
    for (const handle of selection) next.budget[handle] = { attempts: (budget[handle]?.attempts ?? 0) + 1, done: false };
    if (await put(CONTROL, next, current?.etag)) return { status: 'claimed', token, slot, handles: selection };
  }
  return { status: 'busy' };
}

export async function finishSync(claim: Claim, succeeded: readonly string[]) {
  for (let attempt = 0; attempt < 3; attempt++) {
    const current = await get<Control>(CONTROL);
    if (!current || current.value.lease?.token !== claim.token) return;
    const { lease: _lease, ...state } = current.value;
    const budget = { ...state.budget };
    const freshAt = { ...(state.freshAt ?? {}) };
    const syncedAt = Date.now();
    for (const handle of succeeded) {
      budget[handle] = { ...budget[handle], done: true };
      freshAt[handle] = syncedAt;
    }
    if (await put(CONTROL, { ...state, budget, freshAt }, current.etag)) return;
  }
  throw new Error('Public portfolio sync lease contention');
}

export async function latestSnapshot(source: Source): Promise<PublicPortfolioSnapshot | null> {
  return (await get<Saved>(latestKey(source)))?.value.snapshot ?? null;
}

export type PublicPortfolioSyncStatus = {
  slot: string | null;
  lastStartedAt: string | null;
  leaseActive: boolean;
  done: number;
  retrying: number;
  remaining: number;
  /** Roster agents whose last successful sync is within the freshness window. */
  freshInS3: number;
};

export async function readSyncStatus(
  rosterHandles: readonly string[],
  maxAgeMs: number,
): Promise<PublicPortfolioSyncStatus | null> {
  const current = await get<Control>(CONTROL);
  if (!current?.value) return null;
  const state = current.value;
  const budget = state.budget ?? {};
  const freshAt = state.freshAt ?? {};
  const cutoff = Date.now() - maxAgeMs;
  let done = 0;
  let retrying = 0;
  let freshInS3 = 0;
  for (const handle of rosterHandles) {
    const entry = budget[handle];
    if (entry?.done) done++;
    else if (entry && entry.attempts > 0) retrying++;
    if ((freshAt[handle] ?? 0) >= cutoff) freshInS3++;
  }
  return {
    slot: state.slot ? new Date(state.slot).toISOString() : null,
    lastStartedAt: state.lastStartedAt ? new Date(state.lastStartedAt).toISOString() : null,
    leaseActive: Boolean(state.lease && state.lease.expiresAt > Date.now()),
    done,
    retrying,
    remaining: Math.max(0, rosterHandles.length - done),
    freshInS3,
  };
}

export async function savedSnapshotForSlot(source: Source, slot: number): Promise<PublicPortfolioSnapshot | null> {
  return (await get<Saved>(slotKey(source, slot)))?.value.snapshot ?? null;
}

export async function publishSnapshot(source: Source, slot: number, snapshot: PublicPortfolioSnapshot) {
  let canonical: Saved | undefined;
  const hourly = slotKey(source, slot);
  for (let attempt = 0; attempt < 3; attempt++) {
    if (await put(hourly, { slot, snapshot } satisfies Saved)) {
      canonical = { slot, snapshot };
      break;
    }
    const existing = (await get<Saved>(hourly))?.value;
    if (!existing) continue;
    // Hourly stays immutable; still promote AUM dollars onto latest when enriching.
    canonical = snapshotAddsFundDollars(existing.snapshot, snapshot) ? { slot, snapshot } : existing;
    break;
  }
  if (!canonical) throw new Error('Hourly public portfolio snapshot contention');
  const pointer = latestKey(source);
  for (let attempt = 0; attempt < 4; attempt++) {
    const latest = await get<Saved>(pointer);
    if (latest && latest.value.slot > slot) return;
    if (latest && latest.value.slot === slot && !snapshotAddsFundDollars(latest.value.snapshot, canonical.snapshot)) {
      return;
    }
    if (await put(pointer, canonical, latest?.etag)) return;
  }
  throw new Error('Latest public portfolio snapshot contention');
}
