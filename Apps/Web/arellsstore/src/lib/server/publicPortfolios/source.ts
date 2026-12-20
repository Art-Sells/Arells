import { setTimeout as delay } from 'node:timers/promises';
import { asRecord, dailyPerformance, normalizeFills, normalizeHoldings, readPortfolio, readSpotMeta, TRADE_RETENTION } from './normalize';

const ENDPOINT = 'https://api.hyperliquid.xyz/info';
const MAX_WEIGHT = 1050; // 1200/minute documented, leaving room for other callers on the same egress.
const MAX_BYTES = 2 * 1024 * 1024;
const REQUEST_MS = 4_500;
const MAX_DEXES = 24;

const weights = {
  portfolio: 20,
  userFills: 120, // Base 20 + 1 per 20 results, worst-case 2000.
  userFillsByTime: 120,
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
  async function info(type: keyof typeof weights, params: Record<string, unknown> = {}): Promise<unknown> {
    const weight = weights[type];
    for (let attempt = 0; attempt < 2; attempt++) {
      const timeLeft = deadline - Date.now();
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
      if (response.ok) return readCappedJson(response);
      await response.body?.cancel();
      if (response.status === 429 && attempt === 0 && deadline - Date.now() > 1_500 && spent + weight <= MAX_WEIGHT) {
        await delay(750);
        continue;
      }
      if (response.status === 429) throttled = true;
      throw new Error(`Public API returned HTTP ${response.status}`);
    }
    throw new Error('Public API budget exhausted');
  }
  info.remainingWeight = () => (throttled ? 0 : Math.max(0, MAX_WEIGHT - spent));
  return info;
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

export async function fetchVaultSnapshot(
  info: Info,
  address: string,
  markets: MarketMeta,
  previous?: { trades?: { occurredAt: string }[] } | null,
  reserveWeight = 0,
) {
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
  // Keep per-second burst low across Hyperliquid's perp dexes to avoid IP 429s.
  for (let i = 0; i < markets.dexes.length; i += 2) {
    derivatives.push(...await settled(markets.dexes.slice(i, i + 2)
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
  const discussionWindow = parsed.discussionWindow;
  const discussionFallback = discussionWindow && discussionWindow.start.equity > 0
    ? {
      changePercent: ((discussionWindow.end.pnl - discussionWindow.start.pnl) / discussionWindow.start.equity) * 100,
      periodStart: new Date(discussionWindow.start.time).toISOString(),
      periodEnd: new Date(discussionWindow.end.time).toISOString(),
    }
    : null;
  return {
    observedAt: parsed.observedAt,
    performance: daily?.performance ?? (dailyPercent != null && dailyPeriod
      ? { changePercent: dailyPercent, ...dailyPeriod }
      : null),
    discussionDay: parsed.discussionDay,
    discussionPerformance: discussion?.performance ?? (
      discussionFallback && Number.isFinite(discussionFallback.changePercent) ? discussionFallback : null
    ),
    discussionLookbackDays: parsed.discussionLookbackDays,
    pnlUsd: { ...parsed.pnlUsd, '24hr': dailyAmount != null && Number.isFinite(dailyAmount) ? dailyAmount : null },
    pnlPercent: {
      ...parsed.pnlPercent,
      '24hr': dailyPercent,
    },
    return3yrPercent: parsed.return3yrPercent,
    historyYears: parsed.historyYears,
    qualifyingReturnPercent: parsed.qualifyingReturnPercent,
    pnlEquity: {
      ...parsed.pnlEquity,
      '24hr': openingEquity != null && openingEquity > 0 ? openingEquity : null,
    },
    pnlPeriods: {
      ...parsed.pnlPeriods,
      ...(dailyPeriod && { '24hr': dailyPeriod }),
    },
    holdings: normalizeHoldings(spotState, derivatives, markets.spot),
    trades: await vaultTrades(info, address, markets.spot, fills, previous?.trades ?? [], reserveWeight),
  };
}

/** Latest fills, plus older pages when leftover weight budget permits. */
async function vaultTrades(
  info: Info,
  address: string,
  spot: MarketMeta['spot'],
  latest: unknown,
  previous: { occurredAt: string }[],
  reserveWeight = 0,
) {
  const now = Date.now();
  const trades = normalizeFills(latest, spot, address, now);
  const times = [...trades.map((trade) => Date.parse(trade.occurredAt)), ...previous.map((trade) => Date.parse(trade.occurredAt))]
    .filter((time) => Number.isFinite(time));
  const oldestRecent = trades.reduce((oldest, trade) => Math.min(oldest, Date.parse(trade.occurredAt)), now);
  const previousTimes = previous.map((trade) => Date.parse(trade.occurredAt)).filter((time) => Number.isFinite(time));
  const oldestSaved = previousTimes.length ? Math.min(...previousTimes) : oldestRecent;
  const newestSaved = previousTimes.length ? Math.max(...previousTimes) : 0;
  const horizon = now - TRADE_RETENTION;
  let start = horizon;
  let end = oldestRecent - 1;
  if (previousTimes.length && newestSaved < oldestRecent) {
    start = newestSaved;
    end = oldestRecent - 1;
  } else if (oldestSaved > horizon + 86_400_000) {
    start = horizon;
    end = oldestSaved - 1;
  } else {
    return trades;
  }
  if (!(start < end) || !times.length) return trades;
  try {
    // Only spend backfill weight that won't starve the remaining accounts in this sync tick.
    for (let page = 0; page < 2 && start < end; page++) {
      if (info.remainingWeight() - weights.userFillsByTime < reserveWeight) break;
      const raw = await info('userFillsByTime', { user: address, startTime: start, endTime: end, aggregateByTime: false });
      if (!Array.isArray(raw) || !raw.length) break;
      trades.push(...normalizeFills(raw, spot, address, now));
      if (raw.length < 2000) break;
      const last = asRecord(raw.at(-1))?.time;
      if (typeof last !== 'number' || last <= start) break;
      start = last;
    }
  } catch {
    // A budget miss still keeps the latest fills and whatever history is already saved.
  }
  return trades;
}
