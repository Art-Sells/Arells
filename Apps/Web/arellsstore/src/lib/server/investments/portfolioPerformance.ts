import type { AccountValuation, InvestmentActivity, InvestmentPosition, InvestmentSnapshot } from './types';

const DAY = 86_400_000;
const MAX_INTERVAL = 4 * DAY;
const MIN_INTERVAL = 18 * 3_600_000;
const CURRENCY = /^[A-Z]{3}$/;
const DATE = /^\d{4}-\d{2}-\d{2}$/;

/** Private observations, never included in an API or language-model prompt. */
export type PortfolioObservation = {
  observedAt: string;
  accounts: AccountValuation[];
  positions: InvestmentPosition[];
};

function sumPositions(positions: InvestmentPosition[], currency: string): Map<string, number> | null {
  const amounts = new Map<string, number>();
  for (const { symbol, marketValue, currency: positionCurrency } of positions) {
    if (typeof marketValue !== 'number' || !Number.isFinite(marketValue) || positionCurrency !== currency) return null;
    amounts.set(symbol, (amounts.get(symbol) ?? 0) + marketValue);
  }
  return amounts;
}

function contributor(
  before: PortfolioObservation,
  after: PortfolioObservation,
  currency: string,
  change: number,
  trades: InvestmentActivity[],
) {
  // A trade changes holdings independently of market performance. Without lot-level
  // marks, a clean value attribution is only possible on a no-trade interval.
  if (trades.length > 0) return undefined;
  const prior = sumPositions(before.positions, currency);
  const next = sumPositions(after.positions, currency);
  if (!prior || !next || !prior.size || prior.size !== next.size) return undefined;
  const deltas: [string, number][] = [];
  for (const [symbol, amount] of next) {
    if (!prior.has(symbol)) return undefined;
    deltas.push([symbol, amount - prior.get(symbol)!]);
  }
  const attributed = deltas.reduce((sum, [, delta]) => sum + delta, 0);
  if (Math.abs(attributed - change) > Math.max(0.02, Math.abs(change) * 0.02)) return undefined;
  const leading = deltas.sort((a, b) => Math.abs(b[1]) - Math.abs(a[1]))[0];
  return leading && Math.sign(leading[1]) === Math.sign(change) ? leading[0] : undefined;
}

/** Compare only complete, same-currency periods with no known or unclassified cash flows. */
export function getVerifiedPortfolioPerformance(
  history: readonly PortfolioObservation[],
  currentAccounts: readonly AccountValuation[],
  activities: readonly InvestmentActivity[],
): InvestmentSnapshot['performance'] {
  if (!currentAccounts.length) return undefined;
  const currency = currentAccounts[0].currency;
  if (!CURRENCY.test(currency) || currentAccounts.some(({ currency: value }) => value !== currency)) return undefined;
  const ids = new Set(currentAccounts.map(({ id }) => id));
  if (ids.size !== currentAccounts.length) return undefined;
  let through = '9999-12-31';
  for (const { transactionsThrough } of currentAccounts) {
    if (!transactionsThrough || !DATE.test(transactionsThrough)) return undefined;
    if (transactionsThrough < through) through = transactionsThrough;
  }

  const complete = history
    .map((item) => ({ item, time: Date.parse(item.observedAt) }))
    .filter(({ item, time }) => Number.isFinite(time) && item.observedAt.slice(0, 10) <= through &&
      item.accounts.length === ids.size && new Set(item.accounts.map(({ id }) => id)).size === ids.size &&
      item.accounts.every(({ id, amount, currency: code }) => ids.has(id) && code === currency && Number.isFinite(amount)))
    .sort((a, b) => b.time - a.time);
  const after = complete[0];
  if (!after) return undefined;
  const before = complete.find(({ time }) => after.time - time >= MIN_INTERVAL && after.time - time <= MAX_INTERVAL);
  if (!before) return undefined;

  // A provider may expose just the transaction date, so don't assume the missing time
  // puts a deposit, withdrawal, or other unknown event outside this window.
  const left = before.item.observedAt.slice(0, 10);
  const right = after.item.observedAt.slice(0, 10);
  const inPeriod = activities.filter(({ time }) => time.slice(0, 10) >= left && time.slice(0, 10) <= right);
  if (inPeriod.some(({ type }) => type !== 'BUY' && type !== 'SELL')) return undefined;

  const start = before.item.accounts.reduce((sum, { amount }) => sum + amount, 0);
  const end = after.item.accounts.reduce((sum, { amount }) => sum + amount, 0);
  if (!(start > 0) || end < 0 || !Number.isFinite(end)) return undefined;
  const change = end - start;
  const changePercent = change / start * 100;
  if (!Number.isFinite(changePercent) || changePercent === 0) return undefined;
  const topContributorSymbol = contributor(before.item, after.item, currency, change, inPeriod);
  return {
    confirmed: true,
    changePercent,
    periodStart: before.item.observedAt,
    periodEnd: after.item.observedAt,
    ...(topContributorSymbol ? { topContributorSymbol } : {}),
  };
}
