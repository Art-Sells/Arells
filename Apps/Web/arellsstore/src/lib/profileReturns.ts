import type { FeedPerformance } from './agentFeed';
import { PORTFOLIO_RANGES, type PortfolioRange, type PublicPortfolioSnapshot } from './publicPortfolio';

type Percents = PublicPortfolioSnapshot['pnlPercent'];
type Dollars = PublicPortfolioSnapshot['pnlUsd'] | null | undefined;
type Performance = FeedPerformance | null | undefined;
type Equity = PublicPortfolioSnapshot['pnlEquity'];

function rangePercent(range: PortfolioRange, pnlPercent: Percents, performance: Performance) {
  const listed = pnlPercent?.[range];
  if (listed != null && Number.isFinite(listed)) return listed;
  if (range !== '24hr') return null;
  const daily = performance?.changePercent;
  return daily != null && Number.isFinite(daily) ? daily : null;
}

/** Recover account equity from any period that published both $ and a non-zero %. */
function equityBase(pnlPercent: Percents, pnlUsd: Dollars, performance: Performance, pnlEquity: Equity) {
  const stored = pnlEquity && PORTFOLIO_RANGES.map((key) => pnlEquity[key]).find((value) => value != null && value > 0);
  if (stored != null && Number.isFinite(stored)) return stored;
  for (const key of PORTFOLIO_RANGES) {
    const dollars = pnlUsd?.[key];
    const percent = rangePercent(key, pnlPercent, performance);
    if (dollars == null || percent == null || percent === 0) continue;
    if (!Number.isFinite(dollars) || !Number.isFinite(percent)) continue;
    const equity = dollars / (percent / 100);
    if (Number.isFinite(equity) && equity !== 0) return equity;
  }
  return null;
}

/** The profile header's Gained/Lost percent for a period. */
export function periodPercent(
  range: PortfolioRange,
  pnlPercent: Percents,
  pnlUsd: Dollars,
  performance: Performance,
  pnlEquity: Equity,
) {
  const dollars = pnlUsd?.[range];
  const opening = pnlEquity?.[range];
  // Vaults: % is always $ over that period's opening equity so Lost/Gained tracks the dollar line.
  if (dollars != null && Number.isFinite(dollars) && opening != null && opening > 0) {
    const fromEquity = (dollars / opening) * 100;
    if (Number.isFinite(fromEquity)) return fromEquity;
  }

  const listed = rangePercent(range, pnlPercent, performance);
  // A stored 0% with non-zero dollars is stale/wrong — fall through and recover.
  if (listed != null && !(listed === 0 && dollars != null && dollars !== 0)) return listed;

  if (dollars == null || !Number.isFinite(dollars)) return null;
  if (dollars === 0) return 0;

  const equity = equityBase(pnlPercent, pnlUsd, performance, pnlEquity);
  if (equity == null) return null;
  const estimated = (dollars / equity) * 100;
  return Number.isFinite(estimated) ? estimated : null;
}
