import { asRecord, dailyPerformance, normalizeFills, normalizeHoldings, readPortfolio, readSpotMeta } from './normalize';

const ENDPOINT = 'https://api.hyperliquid.xyz/info';
const MAX_WEIGHT = 1050; // 1200/minute documented, leaving room for other callers on the same egress.
const MAX_BYTES = 2 * 1024 * 1024;
const REQUEST_MS = 4_500;
const MAX_DEXES = 24;

const weights = {
  portfolio: 20,
  userFills: 120, // Base 20 + 1 per 20 results, worst-case 2000.
  userNonFundingLedgerUpdates: 20,
  perpDexs: 20,
  spotMeta: 20,
  clearinghouseState: 2,
  spotClearinghouseState: 2,
} as const;

export async function readCappedJson(response: Response): Promise<unknown> {
  if (!response.body) throw new Error('Empty public API response');
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let text = '';
  let bytes = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      bytes += value.byteLength;
      if (bytes > MAX_BYTES) {
        await reader.cancel();
        throw new Error('Public API response exceeded size cap');
      }
      text += decoder.decode(value, { stream: true });
    }
    return JSON.parse(text + decoder.decode()) as unknown;
  } finally {
    reader.releaseLock();
  }
}

export function hyperliquidClient(deadline: number) {
  let spent = 0;
  let throttled = false;
  return async function info(type: keyof typeof weights, params: Record<string, unknown> = {}): Promise<unknown> {
    const timeLeft = deadline - Date.now();
    const weight = weights[type];
    if (throttled || spent + weight > MAX_WEIGHT || timeLeft <= 0) throw new Error('Public API budget exhausted');
    spent += weight;
    const response = await fetch(ENDPOINT, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ...params, type }),
      cache: 'no-store',
      redirect: 'error',
      signal: AbortSignal.timeout(Math.min(timeLeft, REQUEST_MS)),
    });
    if (!response.ok) {
      if (response.status === 429) throttled = true;
      await response.body?.cancel();
      throw new Error(`Public API returned HTTP ${response.status}`);
    }
    return readCappedJson(response);
  };
}

type Info = ReturnType<typeof hyperliquidClient>;

async function settled<T extends readonly unknown[]>(calls: T): Promise<{ -readonly [P in keyof T]: Awaited<T[P]> }> {
  const results = await Promise.allSettled(calls);
  for (const result of results) if (result.status === 'rejected') throw result.reason;
  return results.map((result) => (result as PromiseFulfilledResult<unknown>).value) as { -readonly [P in keyof T]: Awaited<T[P]> };
}

export async function fetchMarketMeta(info: Info) {
  const [spot, rawDexes] = await settled([info('spotMeta'), info('perpDexs')] as const);
  if (!Array.isArray(rawDexes) || rawDexes.length > MAX_DEXES || rawDexes[0] !== null) throw new Error('Invalid public derivatives market list');
  const dexes = rawDexes.slice(1).map((dex) => {
    const name = asRecord(dex)?.name;
    if (typeof name !== 'string' || !/^[a-z0-9]{1,16}$/i.test(name)) throw new Error('Invalid public derivatives market');
    return name;
  });
  return { spot: readSpotMeta(spot), dexes: ['', ...new Set(dexes)] };
}

type MarketMeta = Awaited<ReturnType<typeof fetchMarketMeta>>;

export async function fetchVaultSnapshot(info: Info, address: string, markets: MarketMeta) {
  // userFills provides the latest capped page. Asking for an old startTime can
  // return an old capped page and silently miss the most recent executions.
  const [portfolio, fills, spotState] = await settled([
    info('portfolio', { user: address }),
    info('userFills', { user: address, aggregateByTime: false }),
    info('spotClearinghouseState', { user: address }),
  ] as const);
  const parsed = readPortfolio(portfolio, Date.now());
  const dailyWindow = parsed.dailyWindow;
  const derivatives: unknown[] = [];
  // Limit in-flight requests per vault and wait for every reservation to settle.
  for (let i = 0; i < markets.dexes.length; i += 4) {
    derivatives.push(...await settled(markets.dexes.slice(i, i + 4)
      .map((dex) => info('clearinghouseState', { user: address, ...(dex ? { dex } : {}) }))));
  }
  const performanceFor = async (window: typeof dailyWindow) => {
    if (!window) return null;
    const ledger = await info('userNonFundingLedgerUpdates', {
      user: address, startTime: window.start.time, endTime: window.end.time,
    });
    return dailyPerformance(window, ledger, address);
  };
  const daily = await performanceFor(dailyWindow).catch(() => null);
  const discussion = await performanceFor(parsed.discussionWindow).catch(() => null);
  // Unreconciled ledgers still have Hyperliquid's flow-adjusted PnL curve, like the longer periods.
  const dailyAmount = daily?.amount ?? (dailyWindow ? dailyWindow.end.pnl - dailyWindow.start.pnl : null);
  // When the ledger won't reconcile (or is capped), keep a header % from opening equity —
  // same basis as 1wk/1mnth — so Lost/Gained under @ does not vanish while dollars still show.
  const openingEquity = dailyWindow?.start.equity;
  const curvePercent = dailyAmount != null && Number.isFinite(dailyAmount)
    && openingEquity != null && openingEquity > 0
    ? (dailyAmount / openingEquity) * 100
    : null;
  const dailyPercent = daily?.performance?.changePercent
    ?? (curvePercent != null && Number.isFinite(curvePercent) ? curvePercent : null);
  const dailyPeriod = dailyWindow ? {
    periodStart: new Date(dailyWindow.start.time).toISOString(),
    periodEnd: new Date(dailyWindow.end.time).toISOString(),
  } : null;
  return {
    observedAt: parsed.observedAt,
    performance: daily?.performance ?? (dailyPercent != null && dailyPeriod
      ? { changePercent: dailyPercent, ...dailyPeriod }
      : null),
    discussionDay: parsed.discussionDay,
    discussionPerformance: discussion?.performance ?? null,
    pnlUsd: { ...parsed.pnlUsd, '24hr': dailyAmount != null && Number.isFinite(dailyAmount) ? dailyAmount : null },
    pnlPercent: {
      ...parsed.pnlPercent,
      '24hr': dailyPercent,
    },
    pnlEquity: {
      ...parsed.pnlEquity,
      '24hr': openingEquity != null && openingEquity > 0 ? openingEquity : null,
    },
    pnlPeriods: {
      ...parsed.pnlPeriods,
      ...(dailyPeriod && { '24hr': dailyPeriod }),
    },
    holdings: normalizeHoldings(spotState, derivatives, markets.spot),
    trades: normalizeFills(fills, markets.spot, address, Date.now()),
  };
}
