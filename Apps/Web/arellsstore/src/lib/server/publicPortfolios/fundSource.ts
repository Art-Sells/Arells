import type { PublicPortfolioSnapshot } from '../../publicPortfolio';
import {
  fundBadges, fundPositions, fundReturns, readArkHoldings, readArkTrades, readFundCloses, readStockFitHoldings,
  readStockFitNetAssets, withFundDollarReturns, tradesFromPositions,
} from './fund';
import { asRecord, HOUR, TRADE_RETENTION } from './normalize';
import { readCappedJson } from './source';

const STOCKFIT = 'https://api.stockfit.io/v1';
const ARK = 'https://arkfunds.io/api/v2';
const ARK_FUNDS = new Set(['ARKK', 'ARKW', 'ARKG', 'ARKQ', 'ARKF', 'ARKX']);
const REQUEST_MS = 4_500;
const PRICE_HISTORY_DAYS = 400;
const STOCKFIT_PAGE = 100;

const isoDay = (time: number) => new Date(time).toISOString().slice(0, 10);

async function getJson(url: URL, deadline: number, headers: Record<string, string> = {}): Promise<unknown> {
  const timeLeft = deadline - Date.now();
  if (timeLeft <= 0) throw new Error('Fund source budget exhausted');
  const response = await fetch(url, {
    headers: { Accept: 'application/json', ...headers },
    cache: 'no-store',
    redirect: 'error',
    signal: AbortSignal.timeout(Math.min(timeLeft, REQUEST_MS)),
  });
  if (!response.ok) {
    await response.body?.cancel();
    throw new Error(`Fund source ${url.hostname} returned HTTP ${response.status}`);
  }
  return readCappedJson(response);
}

function stockFitAuth() {
  const key = process.env.STOCKFIT_API_KEY?.trim();
  if (!key) throw new Error('STOCKFIT_API_KEY is not set');
  return { Authorization: `Bearer ${key}` };
}

function stockFitPrices(fund: string, now: number, deadline: number) {
  const url = new URL(`${STOCKFIT}/api/price/history`);
  // Unadjusted history is still split-adjusted; it only leaves dividends in, so returns stay price-only.
  url.search = new URLSearchParams({
    symbol: fund, resolution: '1d', from: isoDay(now - PRICE_HISTORY_DAYS * 24 * HOUR), to: isoDay(now), adjusted: 'false',
  }).toString();
  return getJson(url, deadline, stockFitAuth());
}

/** Quarterly N-PORT AUM. Soft-fail so price returns still publish if profile is down. */
export async function stockFitNetAssets(fund: string, deadline: number): Promise<number | null> {
  try {
    const url = new URL(`${STOCKFIT}/api/fund/profile`);
    url.searchParams.set('symbol', fund);
    return readStockFitNetAssets(await getJson(url, deadline, stockFitAuth()));
  } catch {
    return null;
  }
}

/** Backfill AUM dollars onto a same-hour fund snapshot that only has percents. */
export async function enrichFundSnapshotDollars(
  fund: string, snapshot: PublicPortfolioSnapshot, deadline: number,
): Promise<PublicPortfolioSnapshot> {
  return withFundDollarReturns(snapshot, await stockFitNetAssets(fund, deadline));
}

/** ARK's files are free; other issuers' daily files come through StockFit when a key is configured. */
async function holdingsFor(fund: string, deadline: number) {
  if (ARK_FUNDS.has(fund)) {
    const url = new URL(`${ARK}/etf/holdings`);
    url.searchParams.set('symbol', fund);
    return readArkHoldings(await getJson(url, deadline));
  }
  if (!process.env.STOCKFIT_API_KEY?.trim()) return null;
  const page = async (number: number) => {
    const url = new URL(`${STOCKFIT}/api/fund/holdings/daily`);
    url.search = new URLSearchParams({
      symbol: fund, pageSize: String(STOCKFIT_PAGE), ...(number > 1 ? { page: String(number) } : {}),
    }).toString();
    return asRecord(await getJson(url, deadline, stockFitAuth()));
  };
  const first = await page(1);
  const rows = Array.isArray(first?.data) ? [...first.data] : [];
  const totalPages = typeof first?.totalPages === 'number' && Number.isInteger(first.totalPages) ? first.totalPages : 1;
  // A bad page count must not stall the snapshot sync. 40 pages is 4,000 rows.
  for (let number = 2; number <= Math.min(Math.max(totalPages, 1), 40); number++) {
    const next = await page(number);
    if (Array.isArray(next?.data)) rows.push(...next.data);
  }
  return readStockFitHoldings({ ...first, data: rows });
}

async function arkTrades(fund: string, now: number, deadline: number) {
  const url = new URL(`${ARK}/etf/trades`);
  url.search = new URLSearchParams({ symbol: fund, date_from: isoDay(now - TRADE_RETENTION) }).toString();
  return readArkTrades(await getJson(url, deadline), fund, now);
}

export async function fetchFundSnapshot(
  fund: string, previous: PublicPortfolioSnapshot | null, deadline: number,
): Promise<PublicPortfolioSnapshot> {
  const now = Date.now();
  const [prices, holdings, published, netAssets] = await Promise.all([
    stockFitPrices(fund, now, deadline),
    holdingsFor(fund, deadline),
    ARK_FUNDS.has(fund) ? arkTrades(fund, now, deadline) : null,
    stockFitNetAssets(fund, deadline),
  ]);
  const returns = fundReturns(readFundCloses(prices, now), now, netAssets);
  const positions = holdings ? fundPositions(holdings) : previous?.fundPositions;
  return {
    observedAt: new Date(now).toISOString(),
    ...returns,
    holdings: holdings ? fundBadges(holdings.holdings) : [],
    ...(!holdings && { holdingsUnavailable: true }),
    ...(positions && { fundPositions: positions }),
    trades: published ?? (holdings ? tradesFromPositions(previous?.fundPositions, holdings, fund, now) : []),
  };
}
