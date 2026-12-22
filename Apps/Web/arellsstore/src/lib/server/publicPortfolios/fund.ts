import { createHash } from 'node:crypto';
import { assetDisplayName, cleanIssuerName, isStablecoin } from '../../assetDisplayName';
import {
  DISCUSSION_SAMPLE_TOLERANCE_MS, PORTFOLIO_RANGES, type PortfolioRange, type PublicPortfolioSnapshot,
  type PublicPortfolioTrade,
} from '../../publicPortfolio';
import { asRecord, HOUR, TRADE_RETENTION } from './normalize';

const DAY = 24 * HOUR;
/** A long weekend plus a market holiday. */
export const MAX_FUND_PRICE_AGE = 6 * DAY;
const RANGE_DAYS = { '1wk': 7, '1mnth': 30, '3mnth': 90, '1yr': 365 } as const;
/** Days searched backward for the most recent discussion day with a real move (same cap as members). */
const MAX_DISCUSSION_LOOKBACK_DAYS = 7;
// Weekends and holidays leave no close on many boundaries; the nearest earlier close is used.
const RANGE_TOLERANCE = 5 * DAY;
const MIN_TRADE_WEIGHT = 0.25;
const MIN_NEW_POSITION_WEIGHT = 0.5;
const TRADE_CHANGE = 0.05;
const MIN_FLOW_SAMPLE = 5;
const TICKER = /^[A-Z][A-Z0-9.-]{0,9}$/;

export type FundClose = { date: string; time: number; close: number };
export type FundHolding = { ticker: string; shares: number | null; weight: number; name?: string };
export type FundHoldings = { reportDate: string; holdings: FundHolding[]; complete: boolean };

const easternParts = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'America/New_York', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', hourCycle: 'h23',
});

function eastern(time: number) {
  const parts = Object.fromEntries(easternParts.formatToParts(new Date(time)).map(({ type, value }) => [type, value]));
  return { date: `${parts.year}-${parts.month}-${parts.day}`, hour: Number(parts.hour) };
}

/** 4 PM New York time on a trading date, in UTC. Early-close sessions are rare and keep this nominal time. */
export function marketClose(date: string) {
  const [year, month, day] = date.split('-').map(Number);
  const guess = Date.UTC(year, month - 1, day, 21);
  return guess - (eastern(guess).hour - 16) * HOUR;
}

const isDate = (value: unknown): value is string =>
  typeof value === 'string' && /^\d{4}-\d\d-\d\d$/.test(value) && Number.isFinite(Date.parse(value));

const finite = (value: unknown): number | null => {
  const parsed = typeof value === 'string' && value.trim() ? Number(value) : value;
  return typeof parsed === 'number' && Number.isFinite(parsed) ? parsed : null;
};

/** Daily `[time, close]` bars from StockFit's price history; a session counts only after its close. */
export function readFundCloses(raw: unknown, now: number): FundClose[] {
  const bars = asRecord(raw)?.data;
  if (!Array.isArray(bars)) throw new Error('Invalid fund price history');
  const closes: FundClose[] = [];
  for (const bar of bars) {
    const [start, value] = Array.isArray(bar) ? bar : [];
    // Unadjusted history has no values before StockFit's data window.
    if (value === null) continue;
    const close = finite(value);
    if (typeof start !== 'number' || !Number.isSafeInteger(start) || close === null || close <= 0) {
      throw new Error('Invalid fund price bar');
    }
    // Bars are stamped at midnight UTC of their trading date.
    const date = new Date(start).toISOString().slice(0, 10);
    if (closes.length && closes[closes.length - 1].date >= date) throw new Error('Unordered fund price history');
    const time = marketClose(date);
    if (time <= now) closes.push({ date, time, close });
  }
  if (closes.length < 2) throw new Error('Unavailable fund price history');
  if (now - closes[closes.length - 1].time > MAX_FUND_PRICE_AGE) throw new Error('Stale fund price history');
  return closes;
}

function closeAtOrBefore(closes: FundClose[], time: number) {
  let found: FundClose | null = null;
  for (const close of closes) {
    if (close.time > time) break;
    found = close;
  }
  return found;
}

const percentChange = (from: FundClose, to: FundClose) => (to.close / from.close - 1) * 100;
const periodOf = (start: number, end: number) => ({
  periodStart: new Date(start).toISOString(), periodEnd: new Date(end).toISOString(),
});

/** Latest quarterly net assets (AUM) from StockFit `/api/fund/profile`. Rows are newest-first. */
export function readStockFitNetAssets(raw: unknown): number | null {
  if (!Array.isArray(raw)) return null;
  for (const entry of raw) {
    const net = finite(asRecord(entry)?.netAssets);
    if (net !== null && net > 0) return net;
  }
  return null;
}

/** Fund wallet-scale dollars from ending AUM and price return: netAssets * r / (1 + r). Missing AUM or % stays null. */
export function fundDollarReturns(
  pnlPercent: Record<PortfolioRange, number | null> | undefined,
  netAssets: number | null,
): Record<PortfolioRange, number | null> {
  const pnlUsd = Object.fromEntries(PORTFOLIO_RANGES.map((range) => [range, null])) as Record<PortfolioRange, number | null>;
  if (netAssets == null || !(netAssets > 0) || !Number.isFinite(netAssets) || !pnlPercent) return pnlUsd;
  for (const range of PORTFOLIO_RANGES) {
    const percent = pnlPercent[range];
    if (percent != null && Number.isFinite(percent)) {
      const r = percent / 100;
      if (r > -1) pnlUsd[range] = netAssets * (r / (1 + r));
    }
  }
  return pnlUsd;
}

/** True when every dollar range is empty but at least one percent return exists. */
export function fundSnapshotNeedsDollars(snapshot: PublicPortfolioSnapshot) {
  const hasPercent = PORTFOLIO_RANGES.some((range) => {
    const percent = snapshot.pnlPercent?.[range];
    return percent != null && Number.isFinite(percent);
  });
  if (!hasPercent) return false;
  return PORTFOLIO_RANGES.every((range) => {
    const dollars = snapshot.pnlUsd?.[range];
    return dollars == null || !Number.isFinite(dollars);
  });
}

export function withFundDollarReturns(
  snapshot: PublicPortfolioSnapshot, netAssets: number | null,
): PublicPortfolioSnapshot {
  if (!fundSnapshotNeedsDollars(snapshot)) return snapshot;
  const pnlUsd = fundDollarReturns(snapshot.pnlPercent, netAssets);
  if (PORTFOLIO_RANGES.every((range) => pnlUsd[range] == null)) return snapshot;
  return { ...snapshot, pnlUsd };
}

/** Price returns (splits adjusted, dividends excluded) for the profile and the discussion day. */
export function fundReturns(closes: FundClose[], now: number, netAssets: number | null = null) {
  const last = closes[closes.length - 1];
  const previous = closes[closes.length - 2];
  const pnlPercent: Record<PortfolioRange, number | null> = {
    '24hr': percentChange(previous, last), '1wk': null, '1mnth': null, '3mnth': null, '1yr': null,
  };
  const pnlPeriods: NonNullable<PublicPortfolioSnapshot['pnlPeriods']> = { '24hr': periodOf(previous.time, last.time) };
  for (const [range, days] of Object.entries(RANGE_DAYS) as [keyof typeof RANGE_DAYS, number][]) {
    const boundary = last.time - days * DAY;
    let start = closeAtOrBefore(closes, boundary);
    if (start && boundary - start.time > RANGE_TOLERANCE) start = null;
    // A fund that began trading inside the period reports its whole history; the period start says so.
    if (!start && closes[0].time > boundary) start = closes[0];
    if (!start || start === last) continue;
    pnlPercent[range] = percentChange(start, last);
    pnlPeriods[range] = periodOf(start.time, last.time);
  }
  const YEAR_MS = 365.25 * DAY;
  const historyYears = Math.round(((last.time - closes[0].time) / YEAR_MS) * 100) / 100;
  const threeYearBoundary = last.time - 3 * YEAR_MS;
  let threeYearStart = closeAtOrBefore(closes, threeYearBoundary);
  if (threeYearStart && threeYearBoundary - threeYearStart.time > RANGE_TOLERANCE) threeYearStart = null;
  if (!threeYearStart && closes[0].time > threeYearBoundary) threeYearStart = closes[0];
  const return3yrPercent = threeYearStart && threeYearStart !== last ? percentChange(threeYearStart, last) : null;
  // Strict >= 6-year gate for ETF commenting eligibility: NO inception fallback for ETFs < 6 years old.
  const sixYearBoundary = last.time - 6 * YEAR_MS;
  let sixYearStart = closeAtOrBefore(closes, sixYearBoundary);
  if (sixYearStart && sixYearBoundary - sixYearStart.time > RANGE_TOLERANCE) sixYearStart = null;
  const return6yrPercent = sixYearStart && sixYearStart !== last ? percentChange(sixYearStart, last) : null;
  const qualifyingReturnPercent = return6yrPercent !== null && Number.isFinite(return6yrPercent)
    ? return6yrPercent
    : null;
  // Agents are compared over a completed UTC day. Between sessions a fund's value is its last
  // official close, so each midnight takes the close before it. A day with no session (weekend,
  // holiday, missing bar) or no move steps back one day at a time to the most recent day that
  // did move; the lookback is recorded on the snapshot. A flat day is never discussed.
  const dayEnd = Math.floor((now - DISCUSSION_SAMPLE_TOLERANCE_MS) / DAY) * DAY;
  let discussion: { start: number; end: number; changePercent: number; lookbackDays: number } | null = null;
  for (let back = 0; back < MAX_DISCUSSION_LOOKBACK_DAYS && !discussion; back++) {
    const end = dayEnd - back * DAY;
    const start = end - DAY;
    const opening = closeAtOrBefore(closes, start);
    const closing = closeAtOrBefore(closes, end);
    if (!opening || !closing || closing.time <= start) continue;
    const changePercent = percentChange(opening, closing);
    if (Number.isFinite(changePercent) && changePercent !== 0) discussion = { start, end, changePercent, lookbackDays: back };
  }
  const dayStart = dayEnd - DAY;
  return {
    performance: { changePercent: pnlPercent['24hr']!, ...periodOf(previous.time, last.time) },
    discussionDay: new Date(discussion?.start ?? dayStart).toISOString().slice(0, 10),
    discussionPerformance: discussion
      ? { changePercent: discussion.changePercent, ...periodOf(discussion.start, discussion.end) }
      : null,
    discussionLookbackDays: discussion ? discussion.lookbackDays : null,
    pnlPercent,
    return3yrPercent,
    return6yrPercent,
    historyYears: Number.isFinite(historyYears) ? historyYears : null,
    qualifyingReturnPercent,
    pnlUsd: fundDollarReturns(pnlPercent, netAssets),
    pnlPeriods,
  };
}

function holdingsFrom(rows: unknown[], read: (row: Record<string, unknown>) => FundHolding | null) {
  const byTicker = new Map<string, FundHolding>();
  for (const raw of rows) {
    const row = asRecord(raw);
    const holding = row && read(row);
    if (!holding) continue;
    const existing = byTicker.get(holding.ticker);
    byTicker.set(holding.ticker, existing ? {
      ticker: holding.ticker,
      shares: existing.shares !== null && holding.shares !== null ? existing.shares + holding.shares : null,
      weight: existing.weight + holding.weight,
      ...(existing.name || holding.name ? { name: existing.name ?? holding.name } : {}),
    } : holding);
  }
  return [...byTicker.values()].sort((a, b) => b.weight - a.weight || a.ticker.localeCompare(b.ticker));
}

const holding = (ticker: unknown, shares: unknown, weight: unknown, name?: unknown): FundHolding | null => {
  // StockFit includes Bloomberg-style US exchange suffixes (e.g. "NTSK US") on some issuers.
  const symbol = typeof ticker === 'string' ? ticker.trim().toUpperCase().replace(/\s+US$/, '') : '';
  const percent = finite(weight);
  const count = finite(shares);
  // 5-letter US tickers ending in XXX (e.g. FGXXX, SPAXX-style sweeps) are money-market cash funds, not stocks.
  if (!TICKER.test(symbol) || /^[A-Z]{2}XXX$/.test(symbol) || isStablecoin(symbol) || percent === null || percent <= 0) return null;
  const label = typeof name === 'string' ? cleanIssuerName(name) ?? undefined : undefined;
  return {
    ticker: symbol,
    shares: count !== null && count > 0 ? count : null,
    weight: percent,
    ...(label ? { name: label } : {}),
  };
};

/** ARK's own daily holdings file, served by arkfunds.io. */
export function readArkHoldings(raw: unknown): FundHoldings {
  const record = asRecord(raw);
  const rows = record?.holdings;
  if (!Array.isArray(rows) || !rows.length || !isDate(record?.date_to)) throw new Error('Invalid ARK holdings');
  const latest = rows.reduce<string>((date, row) => {
    const value = asRecord(row)?.date;
    return isDate(value) && value > date ? value : date;
  }, '');
  if (!latest) throw new Error('Invalid ARK holdings date');
  return {
    reportDate: latest,
    holdings: holdingsFrom(rows.filter((row) => asRecord(row)?.date === latest),
      (row) => holding(row.ticker, row.shares, row.weight)),
    complete: true,
  };
}

// Issuers label cash differently or not at all, e.g. Capital Group's CMQXX, JPMorgan's JIMXX, BlackRock's XTSLA and "USD CASH".
const STOCKFIT_CASH_TITLE = /cash|money market|currenc|spot fx/i;
const STOCKFIT_CASH_NAME = /\b(?:cash|csh) (?:fund|fnd)\b|\bmoney market\b|^usd cash$/i;
const isStockFitCash = (row: Record<string, unknown>) =>
  STOCKFIT_CASH_TITLE.test(String(row.title ?? '')) || STOCKFIT_CASH_NAME.test(String(row.name ?? ''));

/** StockFit's copy of the issuer's daily holdings file. */
export function readStockFitHoldings(raw: unknown): FundHoldings {
  const record = asRecord(raw);
  const rows = record?.data;
  if (!Array.isArray(rows) || !isDate(record?.reportDate)) throw new Error('Invalid StockFit holdings');
  const total = finite(record?.totalResults);
  return {
    reportDate: record.reportDate,
    holdings: holdingsFrom(rows, (row) => isStockFitCash(row)
      ? null : holding(row.ticker, row.units === 'NS' ? row.balance : null, row.pctVal, row.name)),
    complete: total !== null && total <= rows.length,
  };
}

/** Every positive-weight holding, largest portfolio weight first. */
export function fundBadges(holdings: FundHolding[]): PublicPortfolioSnapshot['holdings'] {
  return holdings.map(({ ticker, name }) => ({
    symbol: ticker,
    tone: 'stock',
    name: assetDisplayName(ticker, name),
  }));
}

export function fundPositions({ reportDate, holdings, complete }: FundHoldings): PublicPortfolioSnapshot['fundPositions'] {
  const shares: Record<string, number> = {};
  const names: Record<string, string> = {};
  for (const { ticker, shares: count, name } of holdings) {
    if (count !== null) shares[ticker] = count;
    const label = assetDisplayName(ticker, name);
    if (label && label.toUpperCase() !== ticker.toUpperCase()) names[ticker] = label;
  }
  return {
    reportDate,
    shares,
    ...(Object.keys(names).length ? { names } : {}),
    ...(complete && { complete: true }),
  };
}

const tradeId = (fund: string, ...parts: (string | number)[]) =>
  createHash('sha256').update([fund, ...parts].join(':')).digest('hex').slice(0, 32);

function recent(date: string, now: number) {
  const time = marketClose(date);
  return time <= now && time >= now - TRADE_RETENTION ? new Date(time).toISOString() : null;
}

/** ARK publishes its actual daily buys and sells. The time of day isn't published, so the session close is used. */
export function readArkTrades(raw: unknown, fund: string, now: number): PublicPortfolioTrade[] {
  const rows = asRecord(raw)?.trades;
  if (!Array.isArray(rows)) throw new Error('Invalid ARK trades');
  return rows.flatMap((raw) => {
    const row = asRecord(raw);
    const ticker = typeof row?.ticker === 'string' ? row.ticker.trim().toUpperCase() : '';
    const action = row?.direction === 'Buy' ? 'bought' : row?.direction === 'Sell' ? 'sold' : null;
    const occurredAt = isDate(row?.date) ? recent(row.date, now) : null;
    const shares = finite(row?.shares);
    if (!TICKER.test(ticker) || !action || !occurredAt || shares === null || shares <= 0) return [];
    return [{
      id: tradeId(fund, row!.date as string, ticker, action, shares),
      symbol: ticker, action, occurredAt, realizedPnlUsd: null,
    } satisfies PublicPortfolioTrade];
  });
}

function median(values: number[]) {
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
}

/**
 * Trades between two published holdings files. Investors creating or redeeming fund shares
 * scale every position by about the same factor, so only a change well beyond the median
 * share ratio counts as the manager buying or selling.
 */
export function tradesFromPositions(
  previous: PublicPortfolioSnapshot['fundPositions'] | undefined, current: FundHoldings, fund: string, now: number,
): PublicPortfolioTrade[] {
  const occurredAt = recent(current.reportDate, now);
  if (!previous || previous.reportDate >= current.reportDate || !occurredAt) return [];
  const before = new Map(Object.entries(previous.shares));
  const common = current.holdings.filter(({ ticker, shares }) => shares !== null && (before.get(ticker) ?? 0) > 0);
  if (common.length < MIN_FLOW_SAMPLE) return [];
  const flow = median(common.map(({ ticker, shares }) => shares! / before.get(ticker)!));
  if (!(flow > 0)) return [];
  const trades: PublicPortfolioTrade[] = [];
  const nameFor = (ticker: string) => {
    const raw = current.holdings.find((row) => row.ticker === ticker)?.name ?? previous.names?.[ticker];
    const label = assetDisplayName(ticker, raw);
    return label.toUpperCase() === ticker.toUpperCase() ? undefined : label;
  };
  const add = (ticker: string, action: 'bought' | 'sold') => {
    const name = nameFor(ticker);
    trades.push({
      id: tradeId(fund, current.reportDate, ticker, action),
      symbol: ticker,
      action,
      occurredAt,
      realizedPnlUsd: null,
      ...(name ? { name } : {}),
    });
  };
  for (const { ticker, shares, weight } of common) {
    const change = shares! / before.get(ticker)! / flow - 1;
    if (weight >= MIN_TRADE_WEIGHT && Math.abs(change) >= TRADE_CHANGE) add(ticker, change > 0 ? 'bought' : 'sold');
  }
  // A ticker can enter or leave a partial list without trading; only complete files prove it.
  if (previous.complete && current.complete) {
    const held = new Set(current.holdings.map(({ ticker }) => ticker));
    for (const { ticker, shares, weight } of current.holdings) {
      if (shares !== null && !before.has(ticker) && weight >= MIN_NEW_POSITION_WEIGHT) add(ticker, 'bought');
    }
    for (const ticker of before.keys()) if (!held.has(ticker)) add(ticker, 'sold');
  }
  return trades;
}
