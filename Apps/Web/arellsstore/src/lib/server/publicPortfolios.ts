import { setTimeout as delay } from 'node:timers/promises';
import { PORTFOLIO_RANGES, type PublicPortfolioAgent, type PublicPortfolioSnapshot } from '../publicPortfolio';
import { fundSnapshotNeedsDollars } from './publicPortfolios/fund';
import { enrichFundSnapshotDollars, fetchFundSnapshot } from './publicPortfolios/fundSource';
import { HOUR, mergeTrades, readPortfolio } from './publicPortfolios/normalize';
import { retiredRoster, roster, type PortfolioSource, type VaultSource } from './publicPortfolios/roster';
import { fetchMarketMeta, fetchVaultSnapshot, hyperliquidClient } from './publicPortfolios/source';
import { acquireSync, finishSync, latestSnapshot, publishSnapshot, readSyncStatus, savedSnapshotForSlot } from './publicPortfolios/store';

/** Non-zero $ with a missing/flat % and no opening equity cannot drive Lost/Gained. */
function vaultReturnsInconsistent(snapshot: PublicPortfolioSnapshot) {
  return PORTFOLIO_RANGES.some((range) => {
    const dollars = snapshot.pnlUsd[range];
    if (dollars == null || !Number.isFinite(dollars) || dollars === 0) return false;
    if (snapshot.pnlEquity?.[range] != null && snapshot.pnlEquity[range]! > 0) return false;
    const percent = snapshot.pnlPercent?.[range];
    return percent == null || !Number.isFinite(percent) || percent === 0;
  });
}

function alignVaultReturns(
  snapshot: PublicPortfolioSnapshot,
  parsed: ReturnType<typeof readPortfolio>,
): PublicPortfolioSnapshot {
  const opening = parsed.dailyWindow?.start.equity ?? null;
  const amount = snapshot.pnlUsd['24hr'] ?? (parsed.dailyWindow
    ? parsed.dailyWindow.end.pnl - parsed.dailyWindow.start.pnl : null);
  const dailyPercent = amount != null && Number.isFinite(amount) && opening != null && opening > 0
    ? (amount / opening) * 100
    : parsed.pnlPercent['24hr'];
  const dailyPeriod = parsed.dailyWindow ? {
    periodStart: new Date(parsed.dailyWindow.start.time).toISOString(),
    periodEnd: new Date(parsed.dailyWindow.end.time).toISOString(),
  } : null;
  return {
    ...snapshot,
    pnlUsd: {
      ...parsed.pnlUsd,
      '24hr': amount != null && Number.isFinite(amount) ? amount : snapshot.pnlUsd['24hr'],
    },
    pnlPercent: {
      ...parsed.pnlPercent,
      '24hr': dailyPercent,
    },
    pnlEquity: {
      ...parsed.pnlEquity,
      '24hr': opening != null && opening > 0 ? opening : null,
    },
    performance: dailyPercent != null && Number.isFinite(dailyPercent) && dailyPeriod
      ? { changePercent: dailyPercent, ...dailyPeriod }
      : snapshot.performance,
    pnlPeriods: {
      ...snapshot.pnlPeriods,
      ...parsed.pnlPeriods,
      ...(dailyPeriod && { '24hr': dailyPeriod }),
    },
  };
}

async function repairVaultSnapshot(source: VaultSource, snapshot: PublicPortfolioSnapshot) {
  if (!vaultReturnsInconsistent(snapshot)) return snapshot;
  try {
    const info = hyperliquidClient(Date.now() + 4_500);
    const portfolio = await info('portfolio', { user: source.address });
    return alignVaultReturns(snapshot, readPortfolio(portfolio, Date.now()));
  } catch {
    return snapshot;
  }
}

const profiles = Object.freeze(roster.map(({ profile }) => profile));
// Retired agents still resolve and refresh after the active roster, so their saved threads link to current numbers.
const sources = new Map<string, PortfolioSource>(
  [...roster, ...retiredRoster].map((source) => [source.profile.handle, source]),
);
const syncTargets = [...sources.values()].map(({ profile, kind }) => ({ handle: profile.handle, kind }));
const MAX_SNAPSHOT_AGE = 12 * HOUR;
const FETCH_BUDGET = 35_000;
// Core Hyperliquid weight per account (portfolio + userFills + spot + ~11 dexes + 2 ledgers).
const VAULT_CORE_WEIGHT = 210;

/** The agents that write discussions. */
export function listPublicPortfolioAgents(): readonly PublicPortfolioAgent[] {
  return profiles;
}

export function getPublicPortfolioAgentByHandle(handle: string): PublicPortfolioAgent | null {
  return sources.get(handle.toLowerCase())?.profile ?? null;
}

export function isPublicPortfolioSnapshotStale(snapshot: Pick<PublicPortfolioSnapshot, 'observedAt'>) {
  return !(Date.now() - Date.parse(snapshot.observedAt) <= MAX_SNAPSHOT_AGE);
}

export function readPublicPortfolioSyncStatus() {
  return readSyncStatus(profiles.map((profile) => profile.handle), MAX_SNAPSHOT_AGE);
}

/** Discussions need fresh data; profiles pass `maxAgeMs: Infinity` to show the last saved observation. */
export async function readPublicPortfolioSnapshot(
  handle: string,
  { maxAgeMs = MAX_SNAPSHOT_AGE, repair = true }: { maxAgeMs?: number; repair?: boolean } = {},
): Promise<PublicPortfolioSnapshot | null> {
  const source = sources.get(handle.toLowerCase());
  if (!source) return null;
  try {
    const saved = await latestSnapshot(source);
    if (!saved) return null;
    const age = Date.now() - Date.parse(saved.observedAt);
    if (!Number.isFinite(age) || age < -60_000 || age > maxAgeMs) return null;
    // Vault profiles with $ moves but a flat/missing % get opening equity repaired from Hyperliquid.
    if (repair && source.kind === 'vault') return repairVaultSnapshot(source, saved);
    return saved;
  } catch {
    // An unavailable object is not a zero return.
    return null;
  }
}

/** Call every five minutes: each invocation processes up to 4 Hyperliquid accounts + 8 StockFit ETFs. */
export async function syncPublicPortfolioSnapshots() {
  const deadline = Date.now() + FETCH_BUDGET;
  const claim = await acquireSync(syncTargets);
  if (claim.status !== 'claimed') return claim;

  const info = hyperliquidClient(deadline);
  let markets: ReturnType<typeof fetchMarketMeta> | undefined;
  const succeeded: string[] = [];
  const failed: string[] = [];
  const syncHandle = async (handle: string, reserveWeight = 0) => {
    try {
      const source = sources.get(handle)!;
      const saved = await savedSnapshotForSlot(source, claim.slot);
      if (saved) {
        // Same-hour hourly is immutable; still backfill fund AUM dollars onto latest.
        const snapshot = source.kind === 'fund' && fundSnapshotNeedsDollars(saved)
          ? await enrichFundSnapshotDollars(source.fund, saved, deadline)
          : saved;
        await publishSnapshot(source, claim.slot, snapshot);
      } else {
        const previous = await latestSnapshot(source);
        const fresh = source.kind === 'vault'
          ? await fetchVaultSnapshot(info, source.address, await (markets ??= fetchMarketMeta(info)), previous, reserveWeight)
          : await fetchFundSnapshot(source.fund, previous, deadline);
        if (previous && Date.parse(previous.observedAt) > Date.parse(fresh.observedAt)) throw new Error('Public API clock moved backward');
        await publishSnapshot(source, claim.slot, {
          ...fresh,
          trades: mergeTrades(previous?.trades ?? [], fresh.trades, Date.now(), fresh.discussionPerformance?.periodEnd),
        });
      }
      succeeded.push(handle);
    } catch {
      failed.push(handle);
    }
  };
  const vaultHandles = claim.handles.filter((handle) => sources.get(handle)?.kind === 'vault');
  const fundHandles = claim.handles.filter((handle) => sources.get(handle)?.kind === 'fund');
  const FUND_CONCURRENCY = 5;
  try {
    // Pace StockFit ETFs at concurrency 5 (fits 24 ETFs inside FETCH_BUDGET without WAF bursts) while pacing Hyperliquid accounts sequentially.
    await Promise.all([
      (async () => {
        let nextFund = 0;
        const fundWorker = async () => {
          while (nextFund < fundHandles.length && deadline - Date.now() > 1_500) {
            const index = nextFund++;
            await syncHandle(fundHandles[index]);
          }
        };
        await Promise.all(Array.from({ length: Math.min(FUND_CONCURRENCY, fundHandles.length) }, () => fundWorker()));
      })(),
      (async () => {
        for (let i = 0; i < vaultHandles.length; i++) {
          if (i > 0 && deadline - Date.now() > 2_000) await delay(200);
          const remaining = vaultHandles.length - 1 - i;
          await syncHandle(vaultHandles[i], remaining * VAULT_CORE_WEIGHT);
        }
      })(),
    ]);
    return {
      status: failed.length ? 'partial' as const : 'synced' as const,
      slot: new Date(claim.slot).toISOString(),
      succeeded: succeeded.sort(),
      failed: failed.sort(),
    };
  } finally {
    await finishSync(claim, succeeded);
  }
}
