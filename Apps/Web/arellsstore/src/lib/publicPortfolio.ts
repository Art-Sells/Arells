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

export type PublicPortfolioTrade = {
  id: string;
  symbol: string;
  action: 'bought' | 'sold' | 'opened-long' | 'closed-long' | 'opened-short' | 'closed-short';
  occurredAt: string;
  realizedPnlUsd: number | null;
};

export type PublicPortfolioSnapshot = {
  observedAt: string;
  performance: FeedPerformance | null;
  discussionDay?: string;
  discussionPerformance?: FeedPerformance | null;
  pnlUsd: Record<PortfolioRange, number | null>;
  /** Fund agents report price returns instead of dollars; a fund's dollar scale isn't comparable to a vault's. */
  pnlPercent?: Record<PortfolioRange, number | null>;
  pnlPeriods?: Partial<Record<PortfolioRange, { periodStart: string; periodEnd: string }>>;
  holdings: { symbol: string; tone: string }[];
  /** No holdings source answered, which is different from an empty portfolio. */
  holdingsUnavailable?: boolean;
  /** The fund's published share counts, compared with the next trading day's to find trades. */
  fundPositions?: { reportDate: string; shares: Record<string, number>; complete?: boolean };
  trades: PublicPortfolioTrade[];
};
