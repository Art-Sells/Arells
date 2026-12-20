import type { Request } from 'aws-sdk';
import type { AWSError } from 'aws-sdk/lib/error';
import type { PublicPortfolioSnapshot } from '../publicPortfolio';
import { getServerS3, isMissingS3Object } from './awsS3';
import { publicPortfolioStoragePrefix } from './publicPortfolioStorage';
import { s3BucketNameOrThrow } from './s3Bucket';

export const TOP_PERFORMER_LIMIT = 100;

const LEADERBOARD_KEY = `${publicPortfolioStoragePrefix('public-agent-feed')}leaderboard.json`;
const MAX_S3_MS = 4_000;

export type LeaderboardEntry = {
  /** Roster handle (`market-...`) or connected member profile UUID. */
  id: string;
  kind: 'roster' | 'member';
  handle: string;
  /**
   * Qualifying total % return for Top-100 commenting:
   * - Hyperliquid crypto: 3-year total % (only if account >= 3 years old)
   * - ETFs & connected members: 6-year total % (only if >= 6 years old)
   */
  qualifyingReturnPercent: number;
  /** Majority asset class for Best Investors filtering. */
  assetClass?: 'crypto' | 'stocks';
  /** Trailing 3-year total % return (used for Best Investors ALL & CRYPTO). */
  return3yrPercent?: number | null;
  /** Trailing 6-year total % return (used for Best Investors STOCKS). */
  return6yrPercent?: number | null;
};

export type DailyLeaderboard = {
  /** UTC day (`YYYY-MM-DD`). Recycled automatically when the UTC date changes. */
  day: string;
  computedAt: string;
  includesMembers: boolean;
  memberIdsChecked: string[];
  rosterIdsChecked?: string[];
  top100Ids: string[];
  entries: LeaderboardEntry[];
};

/**
 * Extract the strict age-gated qualifying total % return from a public portfolio snapshot:
 * - Newly synced snapshots explicitly set `qualifyingReturnPercent` (`number` when passing >= 3yr HL / >= 6yr ETF,
 *   `null` when disqualified by age — NEVER falls back to 1yr/24hr!).
 * - Legacy pre-upgrade snapshots (missing both `qualifyingReturnPercent` and `historyYears`) temporarily fall back
 *   until their next sync pass writes `qualifyingReturnPercent`.
 */
export function snapshotQualifyingReturn(snapshot: PublicPortfolioSnapshot | null | undefined): number | null {
  if (!snapshot) return null;
  if (snapshot.qualifyingReturnPercent !== undefined) {
    return typeof snapshot.qualifyingReturnPercent === 'number' && Number.isFinite(snapshot.qualifyingReturnPercent)
      ? snapshot.qualifyingReturnPercent
      : null;
  }
  if (snapshot.historyYears !== undefined) return null;
  if (typeof snapshot.return3yrPercent === 'number' && Number.isFinite(snapshot.return3yrPercent)) {
    return snapshot.return3yrPercent;
  }
  const oneYear = snapshot.pnlPercent?.['1yr'];
  if (typeof oneYear === 'number' && Number.isFinite(oneYear)) return oneYear;
  const daily = snapshot.discussionPerformance?.changePercent ?? snapshot.performance?.changePercent;
  return typeof daily === 'number' && Number.isFinite(daily) ? daily : null;
}

/** Rank combined age-qualified performers descending by total % return; only ranks 1..limit may comment. */
export function rankTopPerformers(
  entries: readonly LeaderboardEntry[],
  limit = TOP_PERFORMER_LIMIT,
): { top100Ids: string[]; entries: LeaderboardEntry[] } {
  const byId = new Map<string, LeaderboardEntry>();
  for (const entry of entries) {
    if (!entry.id || typeof entry.qualifyingReturnPercent !== 'number' || !Number.isFinite(entry.qualifyingReturnPercent)) continue;
    const prev = byId.get(entry.id);
    if (!prev || entry.qualifyingReturnPercent > prev.qualifyingReturnPercent) byId.set(entry.id, entry);
  }
  const sorted = [...byId.values()].sort(
    (a, b) => b.qualifyingReturnPercent - a.qualifyingReturnPercent || a.id.localeCompare(b.id),
  );
  return {
    top100Ids: sorted.slice(0, Math.max(0, limit)).map(({ id }) => id),
    entries: sorted,
  };
}

export function isLeaderboardFreshForDay(
  board: DailyLeaderboard | null,
  day: string,
  options: { requireMembers?: boolean; currentMemberIds?: readonly string[]; currentRosterIds?: readonly string[] } = {},
): boolean {
  if (!board || board.day !== day || !Array.isArray(board.top100Ids)) return false;
  if (options.requireMembers) {
    if (!board.includesMembers) return false;
    if (options.currentMemberIds?.length) {
      const checked = new Set(board.memberIdsChecked ?? []);
      if (options.currentMemberIds.some((id) => !checked.has(id))) return false;
    }
  }
  if (options.currentRosterIds?.length) {
    // Refresh the board when newly synced roster snapshots arrive (e.g. after a member-first tick ran
    // before roster snapshots existed), without thrashing on roster handles already checked today.
    const checked = new Set(board.rosterIdsChecked?.length ? board.rosterIdsChecked : board.entries.map(({ id }) => id));
    if (options.currentRosterIds.some((id) => !checked.has(id))) return false;
  }
  return true;
}

function isConflict(error: unknown): boolean {
  const { statusCode, code } = (error ?? {}) as { statusCode?: number; code?: string };
  return statusCode === 412 || statusCode === 409 || code === 'PreconditionFailed' || code === 'ConditionalRequestConflict';
}

function bounded<T>(request: Request<T, AWSError>, deadline: number): Promise<T> {
  const ms = Math.min(MAX_S3_MS, deadline - Date.now());
  if (ms <= 0) {
    request.abort?.();
    return Promise.reject(new Error('Leaderboard S3 deadline exceeded'));
  }
  const timer = setTimeout(() => request.abort?.(), ms);
  return request.promise().finally(() => clearTimeout(timer));
}

async function readVersionedLeaderboard(
  deadline: number,
): Promise<{ value: DailyLeaderboard | null; etag?: string }> {
  try {
    const response = await bounded(
      getServerS3().getObject({ Bucket: s3BucketNameOrThrow(), Key: LEADERBOARD_KEY }),
      deadline,
    );
    if (!response.Body) return { value: null, etag: response.ETag };
    const parsed = JSON.parse(response.Body.toString()) as Partial<DailyLeaderboard>;
    if (typeof parsed.day !== 'string' || !Array.isArray(parsed.top100Ids)) {
      return { value: null, etag: response.ETag };
    }
    return {
      etag: response.ETag,
      value: {
        day: parsed.day,
        computedAt: typeof parsed.computedAt === 'string' ? parsed.computedAt : new Date().toISOString(),
        includesMembers: parsed.includesMembers === true,
        memberIdsChecked: Array.isArray(parsed.memberIdsChecked) ? parsed.memberIdsChecked.filter((v): v is string => typeof v === 'string') : [],
        rosterIdsChecked: Array.isArray(parsed.rosterIdsChecked) ? parsed.rosterIdsChecked.filter((v): v is string => typeof v === 'string') : [],
        top100Ids: parsed.top100Ids.filter((v): v is string => typeof v === 'string'),
        entries: Array.isArray(parsed.entries) ? parsed.entries : [],
      },
    };
  } catch (error) {
    if (isMissingS3Object(error)) return { value: null };
    return { value: null };
  }
}

export async function readDailyLeaderboard(deadline = Date.now() + MAX_S3_MS): Promise<DailyLeaderboard | null> {
  return (await readVersionedLeaderboard(deadline)).value;
}

export async function writeDailyLeaderboard(
  board: DailyLeaderboard,
  deadline = Date.now() + MAX_S3_MS,
): Promise<void> {
  for (let attempt = 0; attempt < 3; attempt++) {
    const { etag } = await readVersionedLeaderboard(deadline);
    const request = getServerS3().putObject({
      Bucket: s3BucketNameOrThrow(),
      Key: LEADERBOARD_KEY,
      ContentType: 'application/json',
      Body: JSON.stringify(board),
      ...(!etag ? { IfNoneMatch: '*' } : {}),
    });
    if (etag) request.on('build', () => { request.httpRequest.headers['If-Match'] = etag; });
    try {
      await bounded(request, deadline);
      return;
    } catch (error) {
      if (isConflict(error)) continue;
      return;
    }
  }
}

export function buildDailyLeaderboard(
  day: string,
  entries: readonly LeaderboardEntry[],
  options: {
    includesMembers: boolean;
    memberIdsChecked?: readonly string[];
    rosterIdsChecked?: readonly string[];
    limit?: number;
    now?: number;
  },
): DailyLeaderboard {
  const { top100Ids, entries: ranked } = rankTopPerformers(entries, options.limit ?? TOP_PERFORMER_LIMIT);
  return {
    day,
    computedAt: new Date(options.now ?? Date.now()).toISOString(),
    includesMembers: options.includesMembers,
    memberIdsChecked: [...new Set(options.memberIdsChecked ?? [])],
    rosterIdsChecked: [...new Set(options.rosterIdsChecked ?? [])],
    top100Ids,
    entries: ranked,
  };
}
