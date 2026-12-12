import type { PublicPortfolioSnapshot } from '../../publicPortfolio';
import {
  fundBadges, fundPositions, fundReturns, readArkHoldings, readArkTrades, readFundCloses, readStockFitHoldings,
  tradesFromPositions,
} from './fund';
import { HOUR, TRADE_RETENTION } from './normalize';
import { readCappedJson } from './source';

const MASSIVE = 'https://api.massive.com';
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

function massivePrices(fund: string, now: number, deadline: number) {
  const key = process.env.MASSIVE_API_KEY?.trim();
  if (!key) throw new Error('MASSIVE_API_KEY is not set');
  const url = new URL(`${MASSIVE}/v2/aggs/ticker/${encodeURIComponent(fund)}/range/1/day/` +
    `${isoDay(now - PRICE_HISTORY_DAYS * 24 * HOUR)}/${isoDay(now)}`);
  url.search = new URLSearchParams({ adjusted: 'true', sort: 'asc', limit: '50000', apiKey: key }).toString();
  return getJson(url, deadline);
}

/** ARK's files are free; other issuers' daily files come through StockFit when a key is configured. */
async function holdingsFor(fund: string, deadline: number) {
  if (ARK_FUNDS.has(fund)) {
    const url = new URL(`${ARK}/etf/holdings`);
    url.searchParams.set('symbol', fund);
    return readArkHoldings(await getJson(url, deadline));
  }
  const key = process.env.STOCKFIT_API_KEY?.trim();
  if (!key) return null;
  const url = new URL(`${STOCKFIT}/api/fund/holdings/daily`);
  url.search = new URLSearchParams({ symbol: fund, pageSize: String(STOCKFIT_PAGE) }).toString();
  return readStockFitHoldings(await getJson(url, deadline, { Authorization: `Bearer ${key}` }));
}

async function arkTrades(fund: string, now: number, deadline: number) {
  const url = new URL(`${ARK}/etf/trades`);
  url.search = new URLSearchParams({ symbol: fund, date_from: isoDay(now - TRADE_RETENTION) }).toString();
  return readArkTrades(await getJson(url, deadline), fund, now);
}

/** Massive allows about five calls a minute on the current plan, so each fund costs one price call per refresh. */
export async function fetchFundSnapshot(
  fund: string, previous: PublicPortfolioSnapshot | null, deadline: number,
): Promise<PublicPortfolioSnapshot> {
  const now = Date.now();
  const [prices, holdings, published] = await Promise.all([
    massivePrices(fund, now, deadline),
    holdingsFor(fund, deadline),
    ARK_FUNDS.has(fund) ? arkTrades(fund, now, deadline) : null,
  ]);
  const returns = fundReturns(readFundCloses(prices, now), now);
  const positions = holdings ? fundPositions(holdings) : previous?.fundPositions;
  return {
    observedAt: new Date(now).toISOString(),
    ...returns,
    pnlUsd: { '24hr': null, '1wk': null, '1mnth': null, '3mnth': null, '1yr': null },
    holdings: holdings ? fundBadges(holdings.holdings) : [],
    ...(!holdings && { holdingsUnavailable: true }),
    ...(positions && { fundPositions: positions }),
    trades: published ?? (holdings ? tradesFromPositions(previous?.fundPositions, holdings, fund, now) : []),
  };
}
