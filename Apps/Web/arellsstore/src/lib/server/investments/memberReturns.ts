import { isCryptoSymbol, isStablecoin } from '../../assetDisplayName';
import { PORTFOLIO_RANGES, type PortfolioRange } from '../../publicPortfolio';
import { agentEnvironment } from '../agentEnvironment';
import { readInvestmentSnapshot } from '../investments';
import type { InvestmentActivity, InvestmentPosition } from './types';

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const MIN_HOLDING_USD = 0.01;
const CACHE_TTL_MS = 5 * 60_000;
const FETCH_TIMEOUT_MS = 5_000;
const MAX_POSITIONS = 25;
/** Keep Coinbase candle bursts under their 10 req/sec public limit (each coin makes 3 requests). */
const SERIES_BATCH_SIZE = 2;
const SERIES_BATCH_PAUSE_MS = 150;

const RANGE_DAYS: Record<PortfolioRange, number> = {
  '24hr': 1,
  '1wk': 7,
  '1mnth': 30,
  '3mnth': 90,
  '1yr': 365,
};

export type PricePoint = { time: number; price: number };

export type PriceSeries = {
  /** Hourly points (when available, e.g. crypto 24hr window). */
  hourly: PricePoint[];
  /** Daily close points sorted ascending by time. */
  daily: PricePoint[];
};

export type MemberPortfolioReturns = {
  pnlUsd: Record<PortfolioRange, number | null>;
  pnlPercent: Record<PortfolioRange, number | null>;
  pnlEquity: Record<PortfolioRange, number | null>;
};

const seriesCache = new Map<string, { expiresAt: number; series: PriceSeries | null }>();

const round2 = (value: number) => Math.round(value * 100) / 100;
const round4 = (value: number) => Math.round(value * 10_000) / 10_000;

function isCryptoAsset(assetClass: string): boolean {
  return /crypto|digital.asset/i.test(assetClass);
}

const pause = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

async function fetchJson(url: string, init: RequestInit = {}): Promise<unknown> {
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const response = await fetch(url, {
        ...init,
        cache: 'no-store',
        signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
        headers: { Accept: 'application/json', 'User-Agent': 'Arells', ...(init.headers ?? {}) },
      });
      if (response.ok) return response.json().catch(() => null);
      await response.body?.cancel();
      if (attempt === 0 && (response.status === 429 || response.status === 503)) {
        await pause(400);
        continue;
      }
      return null;
    } catch {
      if (attempt === 0) {
        await pause(250);
        continue;
      }
      return null;
    }
  }
  return null;
}

function parseCoinbaseCandles(raw: unknown): PricePoint[] {
  if (!Array.isArray(raw)) return [];
  const points: PricePoint[] = [];
  for (const row of raw) {
    if (!Array.isArray(row) || row.length < 5) continue;
    const sec = Number(row[0]);
    const close = Number(row[4]);
    if (Number.isFinite(sec) && sec > 0 && Number.isFinite(close) && close > 0) {
      points.push({ time: sec * 1000, price: close });
    }
  }
  return points;
}

function mergeSortedPoints(lists: PricePoint[][]): PricePoint[] {
  const byTime = new Map<number, number>();
  for (const list of lists) {
    for (const { time, price } of list) {
      if (Number.isFinite(time) && Number.isFinite(price) && price > 0) byTime.set(time, price);
    }
  }
  return [...byTime.entries()]
    .sort((a, b) => a[0] - b[0])
    .map(([time, price]) => ({ time, price }));
}

async function fetchCoinbaseSeries(symbol: string, now: number): Promise<PriceSeries | null> {
  const product = `${encodeURIComponent(symbol)}-USD`;
  const base = `https://api.exchange.coinbase.com/products/${product}/candles`;
  const hourlyUrl = `${base}?granularity=3600&start=${encodeURIComponent(new Date(now - 30 * HOUR).toISOString())}&end=${encodeURIComponent(new Date(now).toISOString())}`;
  const recentDailyUrl = `${base}?granularity=86400&start=${encodeURIComponent(new Date(now - 200 * DAY).toISOString())}&end=${encodeURIComponent(new Date(now).toISOString())}`;
  const olderDailyUrl = `${base}?granularity=86400&start=${encodeURIComponent(new Date(now - 380 * DAY).toISOString())}&end=${encodeURIComponent(new Date(now - 199 * DAY).toISOString())}`;

  const [hourlyRaw, recentRaw, olderRaw] = await Promise.all([
    fetchJson(hourlyUrl),
    fetchJson(recentDailyUrl),
    fetchJson(olderDailyUrl),
  ]);
  const hourly = mergeSortedPoints([parseCoinbaseCandles(hourlyRaw)]);
  const daily = mergeSortedPoints([parseCoinbaseCandles(olderRaw), parseCoinbaseCandles(recentRaw)]);
  if (!hourly.length && !daily.length) return null;
  return { hourly, daily };
}

function parseHyperliquidCandles(raw: unknown): PricePoint[] {
  if (!Array.isArray(raw)) return [];
  const points: PricePoint[] = [];
  for (const row of raw) {
    if (!row || typeof row !== 'object') continue;
    const rec = row as Record<string, unknown>;
    const time = Number(rec.t ?? rec.T);
    const close = Number(rec.c);
    if (Number.isFinite(time) && time > 0 && Number.isFinite(close) && close > 0) {
      points.push({ time, price: close });
    }
  }
  return points;
}

async function fetchHyperliquidSeries(symbol: string, now: number): Promise<PriceSeries | null> {
  const post = (interval: '1h' | '1d', startTime: number) =>
    fetchJson('https://api.hyperliquid.xyz/info', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ type: 'candleSnapshot', req: { coin: symbol, interval, startTime, endTime: now } }),
    });
  const [hourlyRaw, dailyRaw] = await Promise.all([
    post('1h', now - 30 * HOUR),
    post('1d', now - 380 * DAY),
  ]);
  const hourly = mergeSortedPoints([parseHyperliquidCandles(hourlyRaw)]);
  const daily = mergeSortedPoints([parseHyperliquidCandles(dailyRaw)]);
  if (!hourly.length && !daily.length) return null;
  return { hourly, daily };
}

async function fetchStockFitSeries(symbol: string, now: number): Promise<PriceSeries | null> {
  const key = agentEnvironment('STOCKFIT_API_KEY');
  if (!key) return null;
  const from = new Date(now - 390 * DAY).toISOString().slice(0, 10);
  const to = new Date(now).toISOString().slice(0, 10);
  const url = `https://api.stockfit.io/v1/api/price/history?${new URLSearchParams({
    symbol, resolution: '1d', from, to, adjusted: 'false',
  })}`;
  const raw = await fetchJson(url, { headers: { Authorization: `Bearer ${key}` } });
  const bars = raw && typeof raw === 'object' ? (raw as Record<string, unknown>).data : null;
  if (!Array.isArray(bars)) return null;
  const points: PricePoint[] = [];
  for (const bar of bars) {
    if (!Array.isArray(bar) || bar.length < 2 || bar[1] === null) continue;
    const time = Number(bar[0]);
    const close = Number(bar[1]);
    if (Number.isFinite(time) && time > 0 && Number.isFinite(close) && close > 0) {
      points.push({ time, price: close });
    }
  }
  const daily = mergeSortedPoints([points]);
  return daily.length >= 2 ? { hourly: [], daily } : null;
}

async function loadPriceSeries(symbol: string, assetClass: string, now: number): Promise<PriceSeries | null> {
  const cacheKey = `${isCryptoAsset(assetClass) ? 'crypto' : 'equity'}:${symbol}`;
  const cached = seriesCache.get(cacheKey);
  if (cached && cached.expiresAt > now) return cached.series;

  let series: PriceSeries | null = null;
  if (isCryptoAsset(assetClass)) {
    const coinbase = await fetchCoinbaseSeries(symbol, now).catch(() => null);
    if (coinbase && coinbase.daily.length >= 2) {
      series = coinbase;
    } else {
      const hl = await fetchHyperliquidSeries(symbol, now).catch(() => null);
      if (hl && hl.daily.length >= 2) {
        series = coinbase?.hourly.length && !hl.hourly.length
          ? { hourly: coinbase.hourly, daily: hl.daily }
          : hl;
      } else {
        series = coinbase ?? hl;
      }
    }
  } else {
    series = await fetchStockFitSeries(symbol, now).catch(() => null);
  }
  // Never cache transient failures or half-loaded series (e.g. Coinbase 429 on daily candles).
  if (series && series.daily.length >= 2) {
    seriesCache.set(cacheKey, { expiresAt: now + CACHE_TTL_MS, series });
  }
  return series;
}

/** Load price series in small batches so cold loads don’t trigger Coinbase’s 10 req/s rate limit. */
async function loadPriceSeriesBatch(
  entries: readonly (readonly [string, string])[],
  now: number,
): Promise<Map<string, PriceSeries | null>> {
  const seriesBySymbol = new Map<string, PriceSeries | null>();
  for (let i = 0; i < entries.length; i += SERIES_BATCH_SIZE) {
    const batch = entries.slice(i, i + SERIES_BATCH_SIZE);
    await Promise.all(batch.map(async ([symbol, assetClass]) => {
      seriesBySymbol.set(symbol, await loadPriceSeries(symbol, assetClass, now).catch(() => null));
    }));
    if (i + SERIES_BATCH_SIZE < entries.length) await pause(SERIES_BATCH_PAUSE_MS);
  }
  return seriesBySymbol;
}

function pointAtOrBefore(points: PricePoint[], target: number, maxGapMs: number): PricePoint | null {
  let candidate: PricePoint | null = null;
  for (const point of points) {
    if (point.time <= target) candidate = point;
    else break;
  }
  if (candidate && target - candidate.time <= maxGapMs) return candidate;
  // Fall back to the earliest point slightly after target (e.g. weekend/holiday) within tolerance.
  const next = points.find((point) => point.time >= target && point.time - target <= maxGapMs);
  return next ?? null;
}

function rangePrices(series: PriceSeries, range: PortfolioRange, now: number): { current: number; past: number } | null {
  const latest = series.hourly[series.hourly.length - 1] ?? series.daily[series.daily.length - 1];
  if (!latest || !(latest.price > 0)) return null;

  if (range === '24hr') {
    if (series.hourly.length >= 2) {
      const target = latest.time - 24 * HOUR;
      const past = pointAtOrBefore(series.hourly, target, 4 * HOUR);
      if (past && past.price > 0) return { current: latest.price, past: past.price };
    }
    if (series.daily.length >= 2) {
      const lastDaily = series.daily[series.daily.length - 1];
      const prevDaily = series.daily[series.daily.length - 2];
      if (lastDaily.price > 0 && prevDaily.price > 0) return { current: lastDaily.price, past: prevDaily.price };
    }
    return null;
  }

  if (series.daily.length < 2) return null;
  const target = now - RANGE_DAYS[range] * DAY;
  const past = pointAtOrBefore(series.daily, target, 7 * DAY);
  if (!past || !(past.price > 0)) return null;
  return { current: latest.price, past: past.price };
}

function priceNearTime(series: PriceSeries, time: number): number | null {
  const hourly = series.hourly.length ? pointAtOrBefore(series.hourly, time, 4 * HOUR) : null;
  if (hourly && hourly.price > 0) return hourly.price;
  const daily = series.daily.length ? pointAtOrBefore(series.daily, time, 7 * DAY) : null;
  return daily && daily.price > 0 ? daily.price : null;
}

/**
 * Compute cost-basis / start value for a held position over `[rangeStart, now]`:
 * - Units bought inside `(rangeStart, now]` are valued at their purchase price (or market price at buy time),
 *   so recently acquired assets never invent pre-purchase gains or losses.
 * - Remaining units already held before `rangeStart` are valued at `pair.past`.
 * - Sells and withdrawals are ignored (never counted as losses).
 */
function positionStartValue(
  symbol: string,
  currentValue: number,
  pair: { current: number; past: number },
  series: PriceSeries,
  rangeStart: number,
  now: number,
  activities: readonly InvestmentActivity[] | undefined,
): number {
  const defaultPast = currentValue * (pair.past / pair.current);
  if (!activities?.length || !(pair.current > 0)) return defaultPast;

  const inWindowBuys = activities
    .filter((activity) => {
      if (activity.type !== 'BUY') return false;
      const sym = activity.symbol?.trim().toUpperCase();
      if (sym !== symbol) return false;
      if (activity.currency && activity.currency.toUpperCase() !== 'USD') return false;
      const t = Date.parse(activity.time);
      return Number.isFinite(t) && t > rangeStart && t <= now;
    })
    .sort((a, b) => Date.parse(b.time) - Date.parse(a.time));

  if (!inWindowBuys.length) return defaultPast;

  let remainingUnits = currentValue / pair.current;
  let startValue = 0;

  for (const buy of inWindowBuys) {
    if (remainingUnits <= 1e-12) break;
    const buyTime = Date.parse(buy.time);
    const buyPrice = typeof buy.price === 'number' && Number.isFinite(buy.price) && buy.price > 0
      ? buy.price
      : priceNearTime(series, buyTime);
    if (!buyPrice || !(buyPrice > 0)) continue;
    const units = typeof buy.quantity === 'number' && Number.isFinite(buy.quantity) && buy.quantity > 0
      ? Math.min(remainingUnits, buy.quantity)
      : remainingUnits;
    startValue += units * buyPrice;
    remainingUnits -= units;
  }

  if (remainingUnits > 1e-12) {
    startValue += remainingUnits * pair.past;
  }
  return Number.isFinite(startValue) && startValue > 0 ? startValue : defaultPast;
}

/** Pure computation of public mark-to-market dollar and percent returns across all 5 profile ranges. */
export function computeMemberReturns(
  positions: readonly InvestmentPosition[],
  seriesBySymbol: ReadonlyMap<string, PriceSeries | null>,
  now = Date.now(),
  activities?: readonly InvestmentActivity[],
): MemberPortfolioReturns | null {
  const aggregated = new Map<string, number>();
  for (const position of positions) {
    const symbol = position.symbol.trim().toUpperCase();
    if (!symbol || isStablecoin(symbol)) continue;
    if (position.currency && position.currency.toUpperCase() !== 'USD') continue;
    const value = position.marketValue;
    if (typeof value !== 'number' || !Number.isFinite(value) || value < MIN_HOLDING_USD) continue;
    aggregated.set(symbol, (aggregated.get(symbol) ?? 0) + value);
  }
  if (!aggregated.size) return null;

  const pnlUsd = {} as Record<PortfolioRange, number | null>;
  const pnlPercent = {} as Record<PortfolioRange, number | null>;
  const pnlEquity = {} as Record<PortfolioRange, number | null>;
  let anyRange = false;

  for (const range of PORTFOLIO_RANGES) {
    const rangeStart = now - RANGE_DAYS[range] * DAY;
    let totalPast = 0;
    let totalGain = 0;
    for (const [symbol, currentValue] of aggregated) {
      const series = seriesBySymbol.get(symbol);
      if (!series) continue;
      const pair = rangePrices(series, range, now);
      if (!pair) continue;
      const pastValue = positionStartValue(symbol, currentValue, pair, series, rangeStart, now, activities);
      if (!Number.isFinite(pastValue) || pastValue <= 0) continue;
      totalPast += pastValue;
      totalGain += currentValue - pastValue;
    }
    if (totalPast > 0) {
      pnlUsd[range] = round2(totalGain);
      pnlPercent[range] = round4((totalGain / totalPast) * 100);
      pnlEquity[range] = round2(totalPast);
      anyRange = true;
    } else {
      pnlUsd[range] = null;
      pnlPercent[range] = null;
      pnlEquity[range] = null;
    }
  }

  return anyRange ? { pnlUsd, pnlPercent, pnlEquity } : null;
}

/** Public 24hr / 1wk / 1mnth / 3mnth / 1yr dollar and percent returns for a connected member profile. */
export async function readMemberPortfolioReturns(email: string, now = Date.now()): Promise<MemberPortfolioReturns | null> {
  const snapshot = await readInvestmentSnapshot(email).catch(() => null);
  if (!snapshot?.positions.length) return null;

  const assets = new Map<string, { assetClass: string; value: number }>();
  for (const position of snapshot.positions) {
    const symbol = position.symbol.trim().toUpperCase();
    if (!symbol || isStablecoin(symbol)) continue;
    if (position.currency && position.currency.toUpperCase() !== 'USD') continue;
    const value = position.marketValue;
    if (typeof value !== 'number' || !Number.isFinite(value) || value < MIN_HOLDING_USD) continue;
    const existing = assets.get(symbol);
    assets.set(symbol, { assetClass: existing?.assetClass ?? position.assetClass, value: (existing?.value ?? 0) + value });
  }
  if (!assets.size) return null;

  const topSymbols = [...assets.entries()]
    .sort((a, b) => b[1].value - a[1].value)
    .slice(0, MAX_POSITIONS);

  const seriesBySymbol = await loadPriceSeriesBatch(
    topSymbols.map(([symbol, { assetClass }]) => [symbol, assetClass] as const),
    now,
  );

  return computeMemberReturns(snapshot.positions, seriesBySymbol, now, snapshot.activities);
}

/** How far back to look when the most recent day did not move. Stablecoins never count. */
const MAX_LOOKBACK_DAYS = 7;

export type MemberDiscussableReturn = {
  changePercent: number;
  periodStart: string;
  periodEnd: string;
  /** 0 when the last 24 hours moved; 1 when the day before did, and so on. */
  lookbackDays: number;
};

export type MemberDiscussableResult =
  | { kind: 'found'; value: MemberDiscussableReturn }
  | { kind: 'skip'; reason: string };

/** Non-stablecoin holdings, valued in USD and summed per symbol. */
function holdingValues(positions: readonly InvestmentPosition[]): Map<string, number> {
  const aggregated = new Map<string, number>();
  for (const position of positions) {
    const symbol = position.symbol.trim().toUpperCase();
    if (!symbol || isStablecoin(symbol)) continue;
    if (position.currency && position.currency.toUpperCase() !== 'USD') continue;
    const value = position.marketValue;
    if (typeof value !== 'number' || !Number.isFinite(value) || value < MIN_HOLDING_USD) continue;
    aggregated.set(symbol, (aggregated.get(symbol) ?? 0) + value);
  }
  return aggregated;
}

/** Prices for one day window: `back` days before now. Day 0 uses the same 24-hour rule as the profile. */
function dayPrices(
  series: PriceSeries,
  back: number,
  now: number,
): { current: number; end: number; past: number } | null {
  if (back === 0) {
    const pair = rangePrices(series, '24hr', now);
    return pair ? { current: pair.current, end: pair.current, past: pair.past } : null;
  }
  const latest = series.hourly[series.hourly.length - 1] ?? series.daily[series.daily.length - 1];
  const end = now - back * DAY;
  const endPoint = pointAtOrBefore(series.daily, end, 2 * DAY);
  const startPoint = pointAtOrBefore(series.daily, end - DAY, 2 * DAY);
  if (!latest || !endPoint || !startPoint || !(latest.price > 0) || !(endPoint.price > 0) || !(startPoint.price > 0)) {
    return null;
  }
  return { current: latest.price, end: endPoint.price, past: startPoint.price };
}

/**
 * The most recent day with a real, non-zero move. A flat day is never discussed:
 * the search steps back one day at a time and reports how many days back it went.
 */
export function computeMemberDiscussableReturn(
  positions: readonly InvestmentPosition[],
  seriesBySymbol: ReadonlyMap<string, PriceSeries | null>,
  now = Date.now(),
): MemberDiscussableResult {
  const holdings = holdingValues(positions);
  if (!holdings.size) {
    const onlyStablecoins = positions.some(({ symbol }) => isStablecoin(symbol.trim().toUpperCase()));
    return {
      kind: 'skip',
      reason: onlyStablecoins
        ? 'the portfolio holds only stablecoins, so there is nothing to discuss'
        : 'no holding has a known value',
    };
  }
  let priced = false;
  for (let back = 0; back < MAX_LOOKBACK_DAYS; back++) {
    let totalStart = 0;
    let totalEnd = 0;
    for (const [symbol, value] of holdings) {
      const series = seriesBySymbol.get(symbol);
      const prices = series ? dayPrices(series, back, now) : null;
      if (!prices) continue;
      priced = true;
      const start = value * (prices.past / prices.current);
      const end = value * (prices.end / prices.current);
      if (!Number.isFinite(start) || !Number.isFinite(end) || start <= 0) continue;
      totalStart += start;
      totalEnd += end;
    }
    if (!(totalStart > 0)) continue;
    const changePercent = round4((totalEnd - totalStart) / totalStart * 100);
    // Flat means it displays as 0.00%, so a 0.004% move is also skipped.
    const shownPercent = Math.round(changePercent * 100) / 100;
    if (!Number.isFinite(changePercent) || shownPercent === 0) continue;
    const end = now - back * DAY;
    return {
      kind: 'found',
      value: {
        changePercent,
        periodStart: new Date(end - DAY).toISOString(),
        periodEnd: new Date(end).toISOString(),
        lookbackDays: back,
      },
    };
  }
  return {
    kind: 'skip',
    reason: priced
      ? `there was no price move in the last ${MAX_LOOKBACK_DAYS} days`
      : 'no price history was available for the holdings',
  };
}

/** Live mark-to-market return for a member's current holdings. Same price sources as the profile page. */
export async function readMemberDiscussableReturn(
  snapshot: { positions: readonly InvestmentPosition[] },
  now = Date.now(),
): Promise<MemberDiscussableResult> {
  const { positions } = snapshot;
  const holdings = holdingValues(positions);
  const assetClassBySymbol = new Map<string, string>();
  for (const position of positions) {
    const symbol = position.symbol.trim().toUpperCase();
    if (holdings.has(symbol) && !assetClassBySymbol.has(symbol)) assetClassBySymbol.set(symbol, position.assetClass);
  }
  const topSymbols = [...holdings.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, MAX_POSITIONS);
  const seriesBySymbol = await loadPriceSeriesBatch(
    topSymbols.map(([symbol]) => [symbol, assetClassBySymbol.get(symbol) ?? ''] as const),
    now,
  );
  return computeMemberDiscussableReturn(positions, seriesBySymbol, now);
}

const SIX_YEAR_DAYS = Math.round(6 * 365.25);
const SIX_YEAR_HISTORY_DAYS = 2220;
const SIX_YEAR_CACHE_TTL_MS = 6 * HOUR;
const sixYearSeriesCache = new Map<string, { expiresAt: number; daily: PricePoint[] | null }>();

async function fetchCoinbaseSixYearDaily(symbol: string, now: number): Promise<PricePoint[] | null> {
  const product = `${encodeURIComponent(symbol)}-USD`;
  const base = `https://api.exchange.coinbase.com/products/${product}/candles`;
  // 8 chunks of 280 days cover ~2,240 days (~6.1 years) within Coinbase's 300-candle cap.
  const chunks = Array.from({ length: 8 }, (_, idx) => {
    const endMs = now - idx * 280 * DAY;
    const startMs = endMs - 280 * DAY;
    return `${base}?granularity=86400&start=${encodeURIComponent(new Date(startMs).toISOString())}&end=${encodeURIComponent(new Date(endMs).toISOString())}`;
  });
  const responses = await Promise.all(chunks.map((url) => fetchJson(url)));
  const daily = mergeSortedPoints(responses.map(parseCoinbaseCandles));
  return daily.length >= 2 ? daily : null;
}

async function fetchHyperliquidSixYearDaily(symbol: string, now: number): Promise<PricePoint[] | null> {
  const raw = await fetchJson('https://api.hyperliquid.xyz/info', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      type: 'candleSnapshot',
      req: { coin: symbol, interval: '1d', startTime: now - SIX_YEAR_HISTORY_DAYS * DAY, endTime: now },
    }),
  });
  const daily = mergeSortedPoints([parseHyperliquidCandles(raw)]);
  return daily.length >= 2 ? daily : null;
}

async function fetchStockFitSixYearDaily(symbol: string, now: number): Promise<PricePoint[] | null> {
  const key = agentEnvironment('STOCKFIT_API_KEY');
  if (!key) return null;
  const from = new Date(now - SIX_YEAR_HISTORY_DAYS * DAY).toISOString().slice(0, 10);
  const to = new Date(now).toISOString().slice(0, 10);
  const url = `https://api.stockfit.io/v1/api/price/history?${new URLSearchParams({
    symbol, resolution: '1d', from, to, adjusted: 'false',
  })}`;
  const raw = await fetchJson(url, { headers: { Authorization: `Bearer ${key}` } });
  const bars = raw && typeof raw === 'object' ? (raw as Record<string, unknown>).data : null;
  if (!Array.isArray(bars)) return null;
  const points: PricePoint[] = [];
  for (const bar of bars) {
    if (!Array.isArray(bar) || bar.length < 2 || bar[1] === null) continue;
    const time = Number(bar[0]);
    const close = Number(bar[1]);
    if (Number.isFinite(time) && time > 0 && Number.isFinite(close) && close > 0) {
      points.push({ time, price: close });
    }
  }
  const daily = mergeSortedPoints([points]);
  return daily.length >= 2 ? daily : null;
}

async function loadSixYearDaily(symbol: string, assetClass: string, now: number): Promise<PricePoint[] | null> {
  const cacheKey = `${isCryptoAsset(assetClass) ? 'crypto' : 'equity'}:${symbol}`;
  const cached = sixYearSeriesCache.get(cacheKey);
  if (cached && cached.expiresAt > now) return cached.daily;
  let daily: PricePoint[] | null = null;
  if (isCryptoAsset(assetClass)) {
    daily = await fetchCoinbaseSixYearDaily(symbol, now).catch(() => null)
      ?? await fetchHyperliquidSixYearDaily(symbol, now).catch(() => null);
  } else {
    daily = await fetchStockFitSixYearDaily(symbol, now).catch(() => null);
  }
  sixYearSeriesCache.set(cacheKey, { expiresAt: now + SIX_YEAR_CACHE_TTL_MS, daily });
  return daily;
}

/**
 * Pure strict N-year mark-to-market total % return across held assets.
 * Only assets with >= N years of observed price history qualify (NO inception fallback).
 */
export function computeMemberHorizonReturnPercent(
  positions: readonly InvestmentPosition[],
  dailyBySymbol: ReadonlyMap<string, PricePoint[] | null>,
  years: number,
  now = Date.now(),
): number | null {
  const aggregated = new Map<string, number>();
  for (const position of positions) {
    const symbol = position.symbol.trim().toUpperCase();
    if (!symbol || isStablecoin(symbol)) continue;
    if (position.currency && position.currency.toUpperCase() !== 'USD') continue;
    const value = position.marketValue;
    if (typeof value !== 'number' || !Number.isFinite(value) || value < MIN_HOLDING_USD) continue;
    aggregated.set(symbol, (aggregated.get(symbol) ?? 0) + value);
  }
  if (!aggregated.size) return null;

  const target = now - Math.round(years * 365.25) * DAY;
  let totalPast = 0;
  let totalCurrent = 0;
  for (const [symbol, currentValue] of aggregated) {
    const daily = dailyBySymbol.get(symbol);
    if (!daily || daily.length < 2) continue;
    const latest = daily[daily.length - 1];
    if (!latest || !(latest.price > 0)) continue;
    // Strict >= N-year boundary check: no inception fallback for younger assets.
    const past = pointAtOrBefore(daily, target, 14 * DAY);
    if (!past || !(past.price > 0) || past === latest) continue;
    const pastValue = currentValue * (past.price / latest.price);
    if (!Number.isFinite(pastValue) || pastValue <= 0) continue;
    totalPast += pastValue;
    totalCurrent += currentValue;
  }
  if (!(totalPast > 0)) return null;
  return round4(((totalCurrent - totalPast) / totalPast) * 100);
}

/** Classify a member's holdings by majority USD value (>50% crypto => 'crypto', else 'stocks'). */
export function classifyMemberAssetClass(positions: readonly InvestmentPosition[]): 'crypto' | 'stocks' {
  let cryptoValue = 0;
  let stockValue = 0;
  for (const position of positions) {
    const symbol = position.symbol.trim().toUpperCase();
    if (!symbol || isStablecoin(symbol)) continue;
    const weight = typeof position.marketValue === 'number' && Number.isFinite(position.marketValue) && position.marketValue > 0
      ? position.marketValue
      : 1;
    if (isCryptoSymbol(symbol)) cryptoValue += weight;
    else stockValue += weight;
  }
  return cryptoValue > stockValue ? 'crypto' : 'stocks';
}

/**
 * Pure strict 6-year mark-to-market total % return across held assets.
 * Only assets with >= 6 years of observed price history qualify (NO inception fallback).
 */
export function computeMemberSixYearReturnPercent(
  positions: readonly InvestmentPosition[],
  dailyBySymbol: ReadonlyMap<string, PricePoint[] | null>,
  now = Date.now(),
): number | null {
  return computeMemberHorizonReturnPercent(positions, dailyBySymbol, 6, now);
}

/** Trailing strict 3yr / 6yr total % returns + asset class for a connected member (reuses one 6yr series fetch). */
export async function readMemberMultiYearReturnPercents(email: string, now = Date.now()): Promise<{
  return3yrPercent: number | null;
  return6yrPercent: number | null;
  assetClass: 'crypto' | 'stocks';
} | null> {
  const snapshot = await readInvestmentSnapshot(email).catch(() => null);
  if (!snapshot?.positions.length) return null;
  const assets = new Map<string, { assetClass: string; value: number }>();
  for (const position of snapshot.positions) {
    const symbol = position.symbol.trim().toUpperCase();
    if (!symbol || isStablecoin(symbol)) continue;
    if (position.currency && position.currency.toUpperCase() !== 'USD') continue;
    const value = position.marketValue;
    if (typeof value !== 'number' || !Number.isFinite(value) || value < MIN_HOLDING_USD) continue;
    const existing = assets.get(symbol);
    assets.set(symbol, { assetClass: existing?.assetClass ?? position.assetClass, value: (existing?.value ?? 0) + value });
  }
  if (!assets.size) return null;
  const topSymbols = [...assets.entries()]
    .sort((a, b) => b[1].value - a[1].value)
    .slice(0, MAX_POSITIONS);
  const dailyBySymbol = new Map<string, PricePoint[] | null>();
  await Promise.all(topSymbols.map(async ([symbol, { assetClass }]) => {
    dailyBySymbol.set(symbol, await loadSixYearDaily(symbol, assetClass, now).catch(() => null));
  }));
  return {
    return3yrPercent: computeMemberHorizonReturnPercent(snapshot.positions, dailyBySymbol, 3, now),
    return6yrPercent: computeMemberHorizonReturnPercent(snapshot.positions, dailyBySymbol, 6, now),
    assetClass: classifyMemberAssetClass(snapshot.positions),
  };
}

/** Trailing strict 6-year total % return for a connected member (used for daily UTC Top-100 ranking). */
export async function readMemberSixYearReturnPercent(email: string, now = Date.now()): Promise<number | null> {
  const multi = await readMemberMultiYearReturnPercents(email, now);
  return multi?.return6yrPercent ?? null;
}
