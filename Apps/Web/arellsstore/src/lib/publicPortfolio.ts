import type { FeedPerformance } from './agentFeed';

export const PORTFOLIO_RANGES = ['24hr', '1wk', '1mnth', '3mnth', '1yr'] as const;
export const DISCUSSION_SAMPLE_TOLERANCE_MS = 90 * 60_000;
export type PortfolioRange = typeof PORTFOLIO_RANGES[number];

export type PublicPortfolioAgent = {
  handle: string;
  name: string;
  avatarUrl: string | null;
  sourceUrl: string;
};

/** Hyperliquid symbols read "BTC (perp)", "HYPE (spot)" or "HYPE/USDC (spot)"; other symbols are shown as saved. */
export function displaySymbol(symbol: string) {
  if (symbol.endsWith(' (perp)')) return `${symbol.slice(0, -' (perp)'.length)} futures`;
  const spot = /^([^/]+)(?:\/[^/]+)? \(spot\)$/.exec(symbol);
  return spot ? spot[1] : symbol;
}

export type PublicPortfolioTrade = {
  id: string;
  symbol: string;
  action: 'bought' | 'sold' | 'opened-long' | 'closed-long' | 'opened-short' | 'closed-short';
  occurredAt: string;
  realizedPnlUsd: number | null;
  /** Trusted display name when known (StockFit issuer name, etc.). */
  name?: string;
};

export type PublicPortfolioSnapshot = {
  observedAt: string;
  performance: FeedPerformance | null;
  discussionDay?: string;
  discussionPerformance?: FeedPerformance | null;
  pnlUsd: Record<PortfolioRange, number | null>;
  /** Fund agents keep price % for Gained/Lost; dollars are AUM × that % when net assets are known. */
  pnlPercent?: Record<PortfolioRange, number | null>;
  /** Opening equity used for vault % = pnlUsd / pnlEquity. Lets the header track $ even when a flat % was stored. */
  pnlEquity?: Partial<Record<PortfolioRange, number | null>>;
  pnlPeriods?: Partial<Record<PortfolioRange, { periodStart: string; periodEnd: string }>>;
  holdings: { symbol: string; tone: string; name?: string }[];
  /** No holdings source answered, which is different from an empty portfolio. */
  holdingsUnavailable?: boolean;
  /** The fund's published share counts, compared with the next trading day's to find trades. */
  fundPositions?: {
    reportDate: string;
    shares: Record<string, number>;
    /** Ticker → display name for the full holdings file (not just badge slice). */
    names?: Record<string, string>;
    complete?: boolean;
  };
  trades: PublicPortfolioTrade[];
};
