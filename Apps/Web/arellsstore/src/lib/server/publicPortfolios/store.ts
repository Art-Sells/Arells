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
// Hyperliquid's shared weight budget fits 4 accounts per tick; StockFit ETFs batch 16 per tick (~3.1h full 600-ETF pass).
const VAULT_CHUNK = 4;
const FUND_CHUNK = 16;
const COOLDOWN = 20_000;
const LEASE_DURATION = 45_000;
const ATTEMPTS_PER_HOUR = 3;
const S3_TIMEOUT = 8_000;

type Versioned<T> = { value: T; etag: string };
type Budget = { attempts: number; done: boolean };
type Control = {
  slot: number;
  lastStartedAt: number;
  lease?: { token: string; expiresAt: number };
  budget: Record<string, Budget>;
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
    // Keep finishing an in-progress pass across UTC hour boundaries so tail accounts never starve.
    const prior = state?.budget ?? {};
    const priorIncomplete = state && state.slot < slot && handles.some((handle) => !prior[handle]?.done);
    const budget = state?.slot === slot || priorIncomplete ? prior : {};
    const pending = entries.filter(({ handle }) => !budget[handle]?.done);
    if (!pending.length) return { status: 'complete' };
    const eligible = pending.filter(({ handle }) => (budget[handle]?.attempts ?? 0) < ATTEMPTS_PER_HOUR);
    if (!eligible.length) return { status: 'retry-exhausted' };
    // Covers requests made late in the prior invocation, even after cold starts
    // or an hourly boundary; reserve across all handles before any provider I/O.
    if (state && now - state.lastStartedAt < COOLDOWN + LEASE_DURATION) return { status: 'cooled-down' };
    const byAttempts = (a: { handle: string }, b: { handle: string }) =>
      (budget[a.handle]?.attempts ?? 0) - (budget[b.handle]?.attempts ?? 0);
    const vaultBatch = eligible.filter((entry) => entry.kind === 'vault').sort(byAttempts).slice(0, VAULT_CHUNK);
    const fundBatch = eligible.filter((entry) => entry.kind === 'fund').sort(byAttempts).slice(0, FUND_CHUNK);
    const selection = [...vaultBatch, ...fundBatch].map((entry) => entry.handle);
    const token = randomUUID();
    const next = {
      slot,
      lastStartedAt: now,
      lease: { token, expiresAt: now + LEASE_DURATION },
      budget: { ...budget },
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
    for (const handle of succeeded) budget[handle] = { ...budget[handle], done: true };
    if (await put(CONTROL, { ...state, budget }, current.etag)) return;
  }
  throw new Error('Public portfolio sync lease contention');
}

export async function latestSnapshot(source: Source): Promise<PublicPortfolioSnapshot | null> {
  return (await get<Saved>(latestKey(source)))?.value.snapshot ?? null;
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
