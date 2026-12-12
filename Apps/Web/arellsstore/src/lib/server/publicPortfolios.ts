import type { PublicPortfolioAgent, PublicPortfolioSnapshot } from '../publicPortfolio';
import { fetchFundSnapshot } from './publicPortfolios/fundSource';
import { HOUR, mergeTrades } from './publicPortfolios/normalize';
import { retiredRoster, roster, type PortfolioSource } from './publicPortfolios/roster';
import { fetchMarketMeta, fetchVaultSnapshot, hyperliquidClient } from './publicPortfolios/source';
import { acquireSync, finishSync, latestSnapshot, publishSnapshot, savedSnapshotForSlot } from './publicPortfolios/store';

const profiles = Object.freeze(roster.map(({ profile }) => profile));
// Retired agents still resolve and refresh after the active roster, so their saved threads link to current numbers.
const sources = new Map<string, PortfolioSource>(
  [...roster, ...retiredRoster].map((source) => [source.profile.handle, source]),
);
const handles = [...sources.keys()];
const MAX_SNAPSHOT_AGE = 6 * HOUR;
const FETCH_BUDGET = 14_000;

/** The agents that write discussions; retired agents are synced but never post. */
export function listPublicPortfolioAgents(): readonly PublicPortfolioAgent[] {
  return profiles;
}

export function getPublicPortfolioAgentByHandle(handle: string): PublicPortfolioAgent | null {
  return sources.get(handle.toLowerCase())?.profile ?? null;
}

export function isPublicPortfolioSnapshotStale(snapshot: Pick<PublicPortfolioSnapshot, 'observedAt'>) {
  return !(Date.now() - Date.parse(snapshot.observedAt) <= MAX_SNAPSHOT_AGE);
}

/** Discussions need fresh data; profiles pass `maxAgeMs: Infinity` to show the last saved observation. */
export async function readPublicPortfolioSnapshot(
  handle: string,
  { maxAgeMs = MAX_SNAPSHOT_AGE }: { maxAgeMs?: number } = {},
): Promise<PublicPortfolioSnapshot | null> {
  const source = sources.get(handle.toLowerCase());
  if (!source) return null;
  try {
    const snapshot = await latestSnapshot(source);
    if (!snapshot) return null;
    const age = Date.now() - Date.parse(snapshot.observedAt);
    if (!Number.isFinite(age) || age < -60_000 || age > maxAgeMs) return null;
    return snapshot;
  } catch {
    // Public reads never contact a provider, and an unavailable object is not a zero return.
    return null;
  }
}

/** Call every five minutes: each invocation processes at most four portfolios in the current UTC hour. */
export async function syncPublicPortfolioSnapshots() {
  const deadline = Date.now() + FETCH_BUDGET;
  const claim = await acquireSync(handles);
  if (claim.status !== 'claimed') return claim;

  const info = hyperliquidClient(deadline);
  let markets: ReturnType<typeof fetchMarketMeta> | undefined;
  const succeeded: string[] = [];
  const failed: string[] = [];
  try {
    await Promise.all(claim.handles.map(async (handle) => {
      try {
        const source = sources.get(handle)!;
        const saved = await savedSnapshotForSlot(source, claim.slot);
        if (saved) {
          // A prior attempt may have written the hourly object and then failed to publish latest.
          await publishSnapshot(source, claim.slot, saved);
        } else {
          const previous = await latestSnapshot(source);
          const fresh = source.kind === 'vault'
            ? await fetchVaultSnapshot(info, source.address, await (markets ??= fetchMarketMeta(info)))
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
    }));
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
