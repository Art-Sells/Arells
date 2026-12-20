import type { NextApiRequest, NextApiResponse } from 'next';
import { isCryptoSymbol } from '../../lib/assetDisplayName';
import { getAgentProfileByHandle } from '../../lib/server/agentProfiles';
import { readDailyLeaderboard, TOP_PERFORMER_LIMIT, type LeaderboardEntry } from '../../lib/server/leaderboard';
import { getPublicPortfolioAgentByHandle, readPublicPortfolioSnapshot } from '../../lib/server/publicPortfolios';

export type TopInvestorItem = {
  rank: number;
  handle: string;
  name: string;
  avatarUrl: string | null;
  assetClass: 'crypto' | 'stocks';
  returnPercent: number;
  returnPeriod: '3yr' | '6yr';
};

export type TopInvestorsResponse = {
  all: TopInvestorItem[];
  stocks: TopInvestorItem[];
  crypto: TopInvestorItem[];
};

type EnrichedInvestor = {
  handle: string;
  name: string;
  avatarUrl: string | null;
  assetClass: 'crypto' | 'stocks';
  return3yrPercent: number | null;
  return6yrPercent: number | null;
};

let cached: { expiresAt: number; payload: TopInvestorsResponse } | null = null;
const CACHE_TTL_MS = 60_000;

function classifyHoldings(holdings: readonly { symbol: string }[]): 'crypto' | 'stocks' {
  if (!holdings.length) return 'stocks';
  const cryptoCount = holdings.filter((h) => isCryptoSymbol(h.symbol)).length;
  return cryptoCount * 2 > holdings.length ? 'crypto' : 'stocks';
}

async function enrichEntry(entry: LeaderboardEntry): Promise<EnrichedInvestor | null> {
  if (entry.kind === 'roster') {
    const agent = getPublicPortfolioAgentByHandle(entry.handle);
    if (!agent) return null;
    let assetClass = entry.assetClass;
    let return3yrPercent = entry.return3yrPercent;
    let return6yrPercent = entry.return6yrPercent;
    if (assetClass === undefined || return3yrPercent === undefined || return6yrPercent === undefined) {
      const snap = await readPublicPortfolioSnapshot(entry.handle, { repair: false, maxAgeMs: Infinity }).catch(() => null);
      if (snap) {
        assetClass ??= classifyHoldings(snap.holdings);
        if (return3yrPercent === undefined) return3yrPercent = snap.return3yrPercent ?? null;
        if (return6yrPercent === undefined) {
          return6yrPercent = snap.return6yrPercent ?? (assetClass === 'stocks' ? entry.qualifyingReturnPercent : null);
        }
      }
    }
    const resolvedClass = assetClass ?? 'stocks';
    return {
      handle: agent.handle,
      name: agent.name,
      avatarUrl: agent.avatarUrl,
      assetClass: resolvedClass,
      return3yrPercent: typeof return3yrPercent === 'number' && Number.isFinite(return3yrPercent) ? return3yrPercent : null,
      return6yrPercent: typeof return6yrPercent === 'number' && Number.isFinite(return6yrPercent)
        ? return6yrPercent
        : resolvedClass === 'stocks' && Number.isFinite(entry.qualifyingReturnPercent)
          ? entry.qualifyingReturnPercent
          : null,
    };
  }

  const profile = await getAgentProfileByHandle(entry.handle).catch(() => null);
  if (!profile) return null;
  const resolvedClass = entry.assetClass ?? 'stocks';
  return {
    handle: profile.handle,
    name: profile.name,
    avatarUrl: profile.avatarUrl,
    assetClass: resolvedClass,
    return3yrPercent: typeof entry.return3yrPercent === 'number' && Number.isFinite(entry.return3yrPercent)
      ? entry.return3yrPercent
      : null,
    return6yrPercent: typeof entry.return6yrPercent === 'number' && Number.isFinite(entry.return6yrPercent)
      ? entry.return6yrPercent
      : Number.isFinite(entry.qualifyingReturnPercent)
        ? entry.qualifyingReturnPercent
        : null,
  };
}

function rankBy(
  items: EnrichedInvestor[],
  period: '3yr' | '6yr',
  filter?: 'crypto' | 'stocks',
): TopInvestorItem[] {
  const scored = items.flatMap((item) => {
    if (filter && item.assetClass !== filter) return [];
    const value = period === '3yr' ? item.return3yrPercent : item.return6yrPercent;
    if (typeof value !== 'number' || !Number.isFinite(value)) return [];
    return [{ ...item, returnPercent: value }];
  });
  scored.sort((a, b) => b.returnPercent - a.returnPercent || a.handle.localeCompare(b.handle));
  return scored.slice(0, TOP_PERFORMER_LIMIT).map((item, idx) => ({
    rank: idx + 1,
    handle: item.handle,
    name: item.name,
    avatarUrl: item.avatarUrl,
    assetClass: item.assetClass,
    returnPercent: item.returnPercent,
    returnPeriod: period,
  }));
}

export default async function handler(req: NextApiRequest, res: NextApiResponse<TopInvestorsResponse | { error: string }>) {
  if (req.method !== 'GET') {
    res.setHeader('Allow', 'GET');
    return res.status(405).json({ error: 'Method not allowed.' });
  }
  res.setHeader('Cache-Control', 'public, s-maxage=60, stale-while-revalidate=300');
  const now = Date.now();
  if (cached && cached.expiresAt > now) {
    return res.status(200).json(cached.payload);
  }
  try {
    const board = await readDailyLeaderboard(now + 4_000).catch(() => null);
    const entries = board?.entries ?? [];
    const enriched = (await Promise.all(entries.map((entry) => enrichEntry(entry))))
      .filter((item): item is EnrichedInvestor => item !== null);
    const payload: TopInvestorsResponse = {
      all: rankBy(enriched, '3yr'),
      crypto: rankBy(enriched, '3yr', 'crypto'),
      stocks: rankBy(enriched, '6yr', 'stocks'),
    };
    cached = { expiresAt: now + CACHE_TTL_MS, payload };
    return res.status(200).json(payload);
  } catch {
    return res.status(200).json({ all: [], stocks: [], crypto: [] });
  }
}
