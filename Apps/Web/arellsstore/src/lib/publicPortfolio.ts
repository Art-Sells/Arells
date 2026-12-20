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
  // HIP-3 builder DEX perps carry a namespace prefix ("xyz:NVDA (perp)"); the market reads as its plain ticker.
  const bare = symbol.replace(/^[a-z0-9]+:(?=[A-Za-z])/i, '');
  if (bare.endsWith(' (perp)')) return `${bare.slice(0, -' (perp)'.length)} futures`;
  if (/-PERP$/i.test(bare)) return `${bare.replace(/-PERP$/i, '')} futures`;
  const spot = /^([^/]+)(?:\/[^/]+)? \(spot\)$/.exec(bare);
  return spot ? spot[1] : bare;
}

/** Keep a futures contract distinct from the spot coin. Spot pairs collapse to the base ticker. */
export function feedAssetKey(symbol: string) {
  const value = symbol.trim();
  const perp = /^(.*?)(?:\s+\(perp\)|-PERP)$/i.exec(value);
  if (perp) {
    const base = (perp[1].split('/')[0] ?? '').trim();
    return base ? `${base} (perp)` : '';
  }
  const spot = /^(.*?)(?:\/[^/]+)?\s+\(spot\)$/i.exec(value);
  if (spot) return spot[1].trim();
  return (value.split('/')[0] ?? value).trim();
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
  /** Days back from the latest completed day to the discussion day; 0 when that day moved. Null when no move was found. */
  discussionLookbackDays?: number | null;
  pnlUsd: Record<PortfolioRange, number | null>;
  /** Fund agents keep price % for Gained/Lost; dollars are AUM × that % when net assets are known. */
  pnlPercent?: Record<PortfolioRange, number | null>;
  /** Trailing 3-year price/equity % return when observed (kept for compatibility). */
  return3yrPercent?: number | null;
  /** Trailing 6-year price % return for ETFs that have at least 6 years of history. */
  return6yrPercent?: number | null;
  /** Exact observed account or ETF history span in years from earliest sample to latest close. */
  historyYears?: number | null;
  /**
   * Strict age-gated total % return for daily UTC Top-100 commenting eligibility:
   * - Hyperliquid accounts: 3-year total % ONLY if history >= 3 years, else null (disqualified from commenting).
   * - ETFs: 6-year total % ONLY if history >= 6 years, else null (disqualified from commenting).
   */
  qualifyingReturnPercent?: number | null;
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
