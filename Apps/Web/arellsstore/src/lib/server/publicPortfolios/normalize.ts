import { createHash } from 'node:crypto';
import { assetDisplayName, isStablecoin, usableHyperliquidFullName } from '../../assetDisplayName';
import { DISCUSSION_SAMPLE_TOLERANCE_MS, type PublicPortfolioSnapshot, type PublicPortfolioTrade } from '../../publicPortfolio';

export const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const MAX_DISCUSSION_LOOKBACK_DAYS = 7;
export const TRADE_RETENTION = 10 * 365 * DAY;
export const MAX_SAVED_TRADES = 10_000;
const FUTURE_SKEW = 60_000;
export const MAX_PORTFOLIO_AGE = 3 * HOUR;

export const asRecord = (value: unknown): Record<string, unknown> | null =>
  value !== null && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown> : null;

function number(value: unknown): number | null {
  if (typeof value !== 'number' && (typeof value !== 'string' || !/^-?\d+(?:\.\d+)?$/.test(value))) return null;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : null;
}

function timestamp(value: unknown): number | null {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0 && value <= 8.64e15
    ? value : null;
}

type Point = { time: number; equity: number; pnl: number };
type Window = { start: Point; end: Point; points: Point[] };

const periodOf = ({ start, end }: Window) => ({
  periodStart: new Date(start.time).toISOString(),
  periodEnd: new Date(end.time).toISOString(),
});

function portfolioPoints(raw: unknown): Point[] | null {
  const window = asRecord(raw);
  if (!Array.isArray(window?.accountValueHistory) || !Array.isArray(window.pnlHistory)
    || window.accountValueHistory.length !== window.pnlHistory.length || window.pnlHistory.length < 2) return null;
  const points: Point[] = [];
  for (let i = 0; i < window.pnlHistory.length; i++) {
    const balance: unknown = window.accountValueHistory[i];
    const profit: unknown = window.pnlHistory[i];
    if (!Array.isArray(balance) || !Array.isArray(profit)) return null;
    const time = timestamp(balance[0]);
    const equity = number(balance[1]);
    const pnl = number(profit[1]);
    if (time === null || time !== profit[0] || equity === null || pnl === null
      || (i > 0 && points[i - 1].time >= time)) return null;
    points.push({ time, equity, pnl });
  }
  return points;
}

function nearest(points: Point[], boundary: number, before: number, after: number): Point | null {
  return points.filter(({ time, equity }) => equity > 0 && time >= boundary - before && time <= boundary + after)
    .reduce<Point | null>((best, p) => !best || Math.abs(p.time - boundary) < Math.abs(best.time - boundary) ? p : best, null);
}

function between(points: Point[], start: Point | null, end: Point | null, maxGap: number): Window | null {
  if (!start || !end || start.time >= end.time) return null;
  const covered = points.slice(points.indexOf(start), points.indexOf(end) + 1);
  if (covered.some((p, i) => p.equity <= 0 || (i > 0 && p.time - covered[i - 1].time > maxGap))) return null;
  return { start, end, points: covered };
}

function coveredWindow(points: Point[], period: number, toleranceBefore: number, toleranceAfter: number, maxGap: number): Window | null {
  const end = points[points.length - 1];
  const boundary = end.time - period;
  if (points[0].time > boundary && period > 30 * DAY) return null;
  return between(points, nearest(points.slice(0, -1), boundary, toleranceBefore, toleranceAfter), end, maxGap);
}

export function readPortfolio(raw: unknown, now: number) {
  if (!Array.isArray(raw)) throw new Error('Invalid public portfolio series');
  const histories = new Map<string, unknown>();
  for (const entry of raw) if (Array.isArray(entry) && typeof entry[0] === 'string') histories.set(entry[0], entry[1]);
  // Use account-wide series, not the separate perp-only view; it can omit spot equity.
  const day = portfolioPoints(histories.get('day'));
  if (!day) throw new Error('Unavailable public portfolio equity');
  const end = day[day.length - 1];
  if (end.time < now - MAX_PORTFOLIO_AGE || end.time > now + FUTURE_SKEW) throw new Error('Stale public portfolio equity');
  const dailyWindow = coveredWindow(day, DAY, 2 * HOUR, HOUR, 6 * HOUR);
  // Latest 24h observations are sampled at different instants per vault. To compare agents,
  // separately build a completed UTC-day window from samples near the same two midnights.
  // If that day had no move, step back one day at a time through the 7-day series.
  const tolerance = DISCUSSION_SAMPLE_TOLERANCE_MS;
  const dayEnd = Math.floor((now - tolerance) / DAY) * DAY;
  const week = portfolioPoints(histories.get('week'));
  let discussionWindow: Window | null = null;
  let discussionDay = new Date(dayEnd - DAY).toISOString().slice(0, 10);
  let discussionLookbackDays: number | null = null;
  if (week) {
    for (let back = 0; back < MAX_DISCUSSION_LOOKBACK_DAYS; back++) {
      const endMs = dayEnd - back * DAY;
      const startMs = endMs - DAY;
      const candidate = between(week,
        nearest(week, startMs, tolerance, tolerance), nearest(week, endMs, tolerance, tolerance), 6 * HOUR);
      if (!candidate || candidate.start.equity <= 0) continue;
      const delta = candidate.end.pnl - candidate.start.pnl;
      if (!Number.isFinite(delta) || delta === 0) continue;
      discussionWindow = candidate;
      discussionDay = new Date(startMs).toISOString().slice(0, 10);
      discussionLookbackDays = back;
      break;
    }
  }
  function longer(name: 'week' | 'month' | 'allTime', period: number, margin: number, maxGap: number) {
    const points = portfolioPoints(histories.get(name));
    // The lifetime curve begins at the vault's first deposit, so a younger vault's whole history is the period.
    const inception = name === 'allTime' && points && points[0].time > points[points.length - 1].time - period
      ? points.find(({ equity }) => equity > 0) ?? null : null;
    const whole = points && (inception
      ? between(points, inception, points[points.length - 1], maxGap)
      : coveredWindow(points, period, margin, margin, maxGap));
    if (!whole || Math.abs(whole.end.time - end.time) > 60_000) return null;
    // Hyperliquid's cumulative, flow-adjusted PnL curve, not total account-value difference.
    const value = whole.end.pnl - whole.start.pnl;
    if (!Number.isFinite(value)) return null;
    // Longer ranges lack a reconciled ledger, so profile % is PnL over opening equity.
    const equity = whole.start.equity > 0 && Number.isFinite(whole.start.equity) ? whole.start.equity : null;
    const percent = equity != null ? (value / equity) * 100 : null;
    return {
      value,
      percent: percent != null && Number.isFinite(percent) ? percent : null,
      equity,
      period: periodOf(whole),
    };
  }
  const weekly = longer('week', 7 * DAY, 4 * HOUR, 10 * HOUR);
  const monthly = longer('month', 30 * DAY, DAY, 2 * DAY);
  // Lifetime samples are a week apart, or two weeks for the oldest vaults, so the nearest one can be 7 days from a boundary.
  const quarterly = longer('allTime', 90 * DAY, 7.5 * DAY, 16 * DAY);
  const annual = longer('allTime', 365 * DAY, 7.5 * DAY, 16 * DAY);
  const allTimePoints = portfolioPoints(histories.get('allTime'));
  const YEAR_MS = 365.25 * DAY;
  const THREE_YEARS_MS = 3 * YEAR_MS;
  const historyYears = allTimePoints && Math.abs(allTimePoints[allTimePoints.length - 1].time - end.time) <= 60_000
    ? (allTimePoints[allTimePoints.length - 1].time - allTimePoints[0].time) / YEAR_MS
    : null;
  // Strict >= 3-year gate for Hyperliquid commenting eligibility: NO inception fallback for accounts < 3 years old,
  // and require at least $100 funded equity at the 3-year boundary so sub-dollar dust accounts cannot distort %.
  const MIN_QUALIFYING_EQUITY_USD = 100;
  const strictThreeYearWindow = allTimePoints && historyYears !== null && historyYears >= 3
    ? coveredWindow(allTimePoints, THREE_YEARS_MS, 14 * DAY, 14 * DAY, 21 * DAY)
    : null;
  const strictThreeYearPercent = strictThreeYearWindow && strictThreeYearWindow.start.equity >= MIN_QUALIFYING_EQUITY_USD
    ? ((strictThreeYearWindow.end.pnl - strictThreeYearWindow.start.pnl) / strictThreeYearWindow.start.equity) * 100
    : null;
  const qualifyingReturnPercent = strictThreeYearPercent !== null && Number.isFinite(strictThreeYearPercent)
    ? strictThreeYearPercent
    : null;
  const threeYear = longer('allTime', 3 * 365 * DAY, 14 * DAY, 21 * DAY);
  return {
    observedAt: new Date(end.time).toISOString(),
    dailyWindow,
    discussionDay,
    discussionWindow,
    discussionLookbackDays,
    return3yrPercent: qualifyingReturnPercent ?? threeYear?.percent ?? annual?.percent ?? null,
    historyYears: historyYears !== null && Number.isFinite(historyYears) ? Math.round(historyYears * 100) / 100 : null,
    qualifyingReturnPercent,
    pnlUsd: {
      '24hr': null,
      '1wk': weekly?.value ?? null,
      '1mnth': monthly?.value ?? null,
      '3mnth': quarterly?.value ?? null,
      '1yr': annual?.value ?? null,
    } satisfies PublicPortfolioSnapshot['pnlUsd'],
    pnlPercent: {
      '24hr': null,
      '1wk': weekly?.percent ?? null,
      '1mnth': monthly?.percent ?? null,
      '3mnth': quarterly?.percent ?? null,
      '1yr': annual?.percent ?? null,
    } satisfies NonNullable<PublicPortfolioSnapshot['pnlPercent']>,
    pnlEquity: {
      '24hr': null,
      '1wk': weekly?.equity ?? null,
      '1mnth': monthly?.equity ?? null,
      '3mnth': quarterly?.equity ?? null,
      '1yr': annual?.equity ?? null,
    } satisfies NonNullable<PublicPortfolioSnapshot['pnlEquity']>,
    pnlPeriods: {
      ...(weekly && { '1wk': weekly.period }),
      ...(monthly && { '1mnth': monthly.period }),
      ...(quarterly && { '3mnth': quarterly.period }),
      ...(annual && { '1yr': annual.period }),
    } satisfies PublicPortfolioSnapshot['pnlPeriods'],
  };
}

export function dailyPerformance(window: Window, rawLedger: unknown, address: string): {
  amount: number;
  performance: PublicPortfolioSnapshot['performance'];
} | null {
  // The endpoint's time-window page is capped. A full/invalid page is not evidence of full flow coverage.
  if (!Array.isArray(rawLedger) || rawLedger.length >= 500) return null;
  const { start, end, points } = window;
  const duration = end.time - start.time;
  let netCash = 0;
  let weightedCash = 0;
  const flows: { time: number; cash: number }[] = [];
  for (const raw of rawLedger) {
    const record = asRecord(raw);
    const time = timestamp(record?.time);
    const delta = asRecord(record?.delta);
    if (time === null || !delta || time < start.time || time > end.time) return null;
    // Exact-boundary ordering relative to the sampled equity is not specified.
    if (time === start.time || time === end.time) return null;
    if (typeof delta.vault !== 'string' || delta.vault.toLowerCase() !== address) return null;
    // Net cash actually withdrawn; requestedUsd includes trader commission.
    // Independently reconcile this convention against the equity and PnL curves.
    const amount = number(delta.type === 'vaultDeposit' ? delta.usdc : delta.type === 'vaultWithdraw' ? delta.netWithdrawnUsd : null);
    if (amount === null || amount <= 0) return null;
    const cash = delta.type === 'vaultDeposit' ? amount : -amount;
    flows.push({ time, cash });
    netCash += cash;
    weightedCash += cash * ((end.time - time) / duration);
  }
  const amount = end.pnl - start.pnl;
  const reconciled = end.equity - start.equity - netCash;
  const tolerance = 0.05 + Math.max(start.equity, end.equity) * 1e-8;
  if (!Number.isFinite(amount) || !Number.isFinite(reconciled) || Math.abs(amount - reconciled) > tolerance) return null;
  const weightedEquity = start.equity + weightedCash;
  let carriedEquity = start.equity;
  let i = 0;
  flows.sort((a, b) => a.time - b.time);
  // Also decline a percentage if recorded flows alone could empty the account between samples.
  let defensible = weightedEquity > 0;
  for (const point of points.slice(1)) {
    while (i < flows.length && flows[i].time <= point.time) {
      carriedEquity += flows[i++].cash;
      if (carriedEquity <= 0) defensible = false;
    }
    carriedEquity = point.equity;
  }
  const changePercent = (amount / weightedEquity) * 100;
  return {
    amount,
    performance: defensible && Number.isFinite(changePercent) ? {
      changePercent,
      ...periodOf(window),
    } : null,
  };
}

const symbolName = (value: unknown) => typeof value === 'string' && /^[\p{L}\p{N}._:+/-]{1,30}$/u.test(value) ? value : null;
const formatSpot = (name: string) => `${name} (spot)`;
const formatPerp = (name: string) => `${name} (perp)`;

export function readSpotMeta(raw: unknown) {
  const meta = asRecord(raw);
  if (!Array.isArray(meta?.tokens) || !Array.isArray(meta.universe)) throw new Error('Invalid public spot metadata');
  const tokens = new Map<number, string>();
  /** Validated HL fullName or curated display name keyed by ticker. */
  const displayNames = new Map<string, string>();
  for (const entry of meta.tokens) {
    const token = asRecord(entry);
    const name = symbolName(token?.name);
    if (typeof token?.index !== 'number' || !Number.isSafeInteger(token.index) || !name) continue;
    tokens.set(token.index, name);
    const full = typeof token.fullName === 'string' ? usableHyperliquidFullName(token.fullName, name) : null;
    const label = full ?? assetDisplayName(name);
    if (label !== name) displayNames.set(name, label);
  }
  const pairs = new Map<string, string>();
  for (const entry of meta.universe) {
    const pair = asRecord(entry);
    if (!Array.isArray(pair?.tokens) || typeof pair.index !== 'number') continue;
    const base = tokens.get(pair.tokens[0]);
    const quote = tokens.get(pair.tokens[1]);
    if (!base || !quote) continue;
    pairs.set(`@${pair.index}`, `${base}/${quote}`);
    if (typeof pair.name === 'string') pairs.set(pair.name, `${base}/${quote}`);
  }
  return { tokens, pairs, displayNames };
}

type SpotMeta = ReturnType<typeof readSpotMeta>;
type Action = PublicPortfolioTrade['action'];
const perpDirections: Record<string, { side: string; actions: Action[] }> = {
  'Open Long': { side: 'B', actions: ['opened-long'] },
  'Close Long': { side: 'A', actions: ['closed-long'] },
  'Open Short': { side: 'A', actions: ['opened-short'] },
  'Close Short': { side: 'B', actions: ['closed-short'] },
  'Long > Short': { side: 'A', actions: ['closed-long', 'opened-short'] },
  'Short > Long': { side: 'B', actions: ['closed-short', 'opened-long'] },
};

export function normalizeFills(raw: unknown, spot: SpotMeta, address: string, now: number): PublicPortfolioTrade[] {
  if (!Array.isArray(raw) || raw.length > 2000) throw new Error('Invalid public fill page');
  return raw.flatMap((item) => {
    const fill = asRecord(item);
    const time = timestamp(fill?.time);
    const size = number(fill?.sz);
    if (!fill || !time || time < now - TRADE_RETENTION || time > now + FUTURE_SKEW || typeof fill.coin !== 'string'
      || typeof fill.tid !== 'number' || !Number.isSafeInteger(fill.tid) || fill.tid <= 0 || size === null || size <= 0) return [];
    const pair = spot.pairs.get(fill.coin);
    const coin = symbolName(fill.coin);
    const spotAction = fill.dir === 'Buy' && fill.side === 'B' ? 'bought' : fill.dir === 'Sell' && fill.side === 'A' ? 'sold' : null;
    const derived = typeof fill.dir === 'string' && Object.hasOwn(perpDirections, fill.dir) ? perpDirections[fill.dir] : null;
    const actions: Action[] = pair ? (spotAction ? [spotAction] : []) : coin && !coin.includes('/') && derived?.side === fill.side ? derived?.actions ?? [] : [];
    return actions.map((action) => ({
      id: createHash('sha256').update(`${address}:${fill.tid}:${action}`).digest('hex').slice(0, 32),
      symbol: pair ? formatSpot(pair) : formatPerp(coin!),
      action,
      occurredAt: new Date(time).toISOString(),
      // Exchange-reported close PnL, not net after fees/funding or proof of a winning trade.
      // Builder-deployed perp collateral varies and spot fills do not establish cost basis.
      realizedPnlUsd: !pair && coin && !coin.includes(':') && action.startsWith('closed-') ? number(fill.closedPnl) : null,
    }));
  });
}

export function normalizeHoldings(rawSpot: unknown, rawPerps: unknown[], spot: SpotMeta): PublicPortfolioSnapshot['holdings'] {
  const balances = asRecord(rawSpot)?.balances;
  if (!Array.isArray(balances)) throw new Error('Invalid public spot holdings');
  const assets = new Set<string>();
  const positions: { name: string; value: number }[] = [];
  for (const state of rawPerps) {
    const items = asRecord(state)?.assetPositions;
    if (!Array.isArray(items)) throw new Error('Invalid public derivatives holdings');
    for (const item of items) {
      const position = asRecord(asRecord(item)?.position);
      const name = symbolName(position?.coin);
      const size = number(position?.szi);
      const value = number(position?.positionValue);
      if (name && size !== null && size !== 0 && value !== null) positions.push({ name, value: Math.abs(value) });
    }
  }
  positions.sort((a, b) => b.value - a.value || a.name.localeCompare(b.name));
  for (const { name } of positions) {
    if (!isStablecoin(name)) assets.add(formatPerp(name));
  }
  for (const item of balances) {
    const balance = asRecord(item);
    const name = typeof balance?.token === 'number' ? spot.tokens.get(balance.token) : undefined;
    const total = number(balance?.total);
    if (name && !isStablecoin(name) && total !== null && total > 0) assets.add(formatSpot(name));
  }
  return [...assets].map((symbol) => {
    const ticker = symbol.replace(/(?:\s+\((?:spot|perp)\))$/i, '').split('/')[0];
    const known = spot.displayNames.get(ticker);
    return {
      symbol,
      tone: symbol.endsWith(' (perp)') ? 'derivative' : 'crypto',
      name: assetDisplayName(symbol, known),
    };
  });
}

export function mergeTrades(previous: PublicPortfolioTrade[], current: PublicPortfolioTrade[], now: number, discussionEnd?: string) {
  const retained = [...new Map([...previous, ...current].map((trade) => [trade.id, trade])).values()]
    .filter((trade) => Date.parse(trade.occurredAt) >= now - TRADE_RETENTION)
    .sort((a, b) => b.occurredAt.localeCompare(a.occurredAt) || a.id.localeCompare(b.id));
  // An active vault can have hundreds of fills after the discussion close.
  // Keep the latest at-or-before-close fill even if newer fills fill the buffer.
  const lastForDiscussion = discussionEnd && retained.find((trade) => trade.occurredAt <= discussionEnd);
  const newest = retained.slice(0, MAX_SAVED_TRADES);
  if (lastForDiscussion && !newest.includes(lastForDiscussion)) newest[MAX_SAVED_TRADES - 1] = lastForDiscussion;
  // A busy book can fill the newest slice. Keep the oldest retained trades too, so a
  // lookback of up to ten years can still cite the latest buy or sell on record.
  if (retained.length > MAX_SAVED_TRADES) {
    const kept = new Set(newest.map((trade) => trade.id));
    for (const trade of retained.slice(-200)) {
      if (kept.has(trade.id)) continue;
      newest.push(trade);
      kept.add(trade.id);
    }
  }
  return newest;
}
