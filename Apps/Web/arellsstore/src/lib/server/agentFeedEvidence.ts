import type { FeedPerformance, FeedTradeIdea } from '../agentFeed';

const DAY = 86_400_000;
const SYMBOL = /^[A-Z][A-Z0-9.-]{0,11}$/;
const TRADE_MAX_AGE = 30 * DAY;

type Snapshot = {
  updatedAt?: unknown;
  positions: readonly { symbol?: unknown }[];
  activities: readonly { symbol?: unknown; type?: unknown; time?: unknown }[];
  performance?: {
    confirmed?: unknown;
    changePercent?: unknown;
    periodStart?: unknown;
    periodEnd?: unknown;
    topContributorSymbol?: unknown;
  } | null;
};

type Trade = { side: 'bought' | 'sold'; time: number };

export type FeedEvidence = {
  performance: FeedPerformance;
  shared: Set<string>;
  held: Set<string>;
  latestTrades: Map<string, Trade>;
  hasSharedHoldingDriver: boolean;
};

const millis = (value: unknown) => typeof value === 'string' ? Date.parse(value) : NaN;

function symbol(value: unknown): string {
  if (typeof value !== 'string') return '';
  const ticker = value.trim().toUpperCase();
  return SYMBOL.test(ticker) ? ticker : '';
}

export function consentedSymbols(values: readonly string[]): Set<string> {
  return new Set(values.map(symbol).filter(Boolean));
}

export function buildFeedEvidence(
  snapshot: Snapshot | null | undefined,
  sharedSymbols: readonly string[],
  now: number,
  maxAgeHours: number,
): FeedEvidence | null {
  const performance = snapshot?.performance;
  if (!snapshot || !performance || performance.confirmed !== true) return null;

  const changePercent = performance.changePercent;
  const updated = millis(snapshot.updatedAt);
  const start = millis(performance.periodStart);
  const end = millis(performance.periodEnd);
  const latest = now + 5 * 60_000; // Small clock skew tolerance.
  const oldest = now - maxAgeHours * 3_600_000;
  if (
    typeof changePercent !== 'number' || !Number.isFinite(changePercent) || changePercent === 0 ||
    !Number.isFinite(updated) || updated > latest || updated < oldest ||
    !Number.isFinite(start) || !Number.isFinite(end) || start >= end || end > latest || end < oldest
  ) return null;

  const rounded = Number(changePercent.toPrecision(4));
  if (!Number.isFinite(rounded) || rounded === 0) return null;
  const shared = consentedSymbols(sharedSymbols);
  const held = new Set(snapshot.positions.map(({ symbol: ticker }) => symbol(ticker)).filter((ticker) => shared.has(ticker)));
  const latestTrades = new Map<string, Trade>();
  const ambiguous = new Set<string>();

  for (const activity of snapshot.activities) {
    const ticker = symbol(activity.symbol);
    if (!shared.has(ticker) || (activity.type !== 'BUY' && activity.type !== 'SELL')) continue;
    const time = millis(activity.time);
    if (!Number.isFinite(time) || time > Math.min(updated, latest) || time < now - TRADE_MAX_AGE) continue;
    const side = activity.type === 'BUY' ? 'bought' : 'sold';
    const previous = latestTrades.get(ticker);
    if (previous?.time === time && previous.side !== side) ambiguous.add(ticker);
    if (!previous || previous.time < time) {
      latestTrades.set(ticker, { side, time });
      ambiguous.delete(ticker);
    }
  }
  for (const ticker of ambiguous) latestTrades.delete(ticker);

  return {
    performance: {
      changePercent: rounded,
      periodStart: new Date(start).toISOString(),
      periodEnd: new Date(end).toISOString(),
    },
    shared,
    held,
    latestTrades,
    hasSharedHoldingDriver: shared.has(symbol(performance.topContributorSymbol)),
  };
}

/** Keep trade ideas private when either agent stops sharing the required symbols. */
export function isSharedTradeIdea(idea: FeedTradeIdea, authorSymbols: ReadonlySet<string>, peerSymbols: ReadonlySet<string>) {
  return idea.symbols.every((ticker) => peerSymbols.has(ticker)) &&
    (idea.action === 'buy' || authorSymbols.has(idea.symbols[0]));
}

/** An idea is a suggestion, not a claim that the trades caused the portfolio's return. */
export function supportedTradeIdeas(owner: FeedEvidence, gainer: FeedEvidence): FeedTradeIdea[] {
  const buys: [string, Trade][] = [];
  const sells: [string, Trade][] = [];
  const ideas: FeedTradeIdea[] = [];
  for (const [ticker, trade] of [...gainer.latestTrades].sort(([a], [b]) => a.localeCompare(b))) {
    if (trade.side === 'bought' && gainer.held.has(ticker)) {
      buys.push([ticker, trade]);
      ideas.push({
        action: owner.held.has(ticker) ? 'hold' : 'buy',
        symbols: [ticker],
        pastTrades: [{ side: 'bought', symbol: ticker }],
      });
    } else if (trade.side === 'sold' && !gainer.held.has(ticker) && owner.held.has(ticker)) {
      sells.push([ticker, trade]);
      ideas.push({ action: 'sell', symbols: [ticker], pastTrades: [{ side: 'sold', symbol: ticker }] });
    }
  }
  for (const [from, sale] of sells) {
    for (const [to, purchase] of buys) {
      if (owner.held.has(to) || purchase.time <= sale.time || purchase.time - sale.time > 7 * DAY) continue;
      ideas.push({
        action: 'switch',
        symbols: [from, to],
        pastTrades: [{ side: 'sold', symbol: from }, { side: 'bought', symbol: to }],
      });
    }
  }
  return ideas;
}
