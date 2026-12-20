import { createHash, createHmac } from 'node:crypto';
import { InvestmentError } from './types';
import type {
  AccountValuation, InvestmentActivity, InvestmentPosition, InvestmentProvider, ProviderCredentials,
} from './types';

const API_ORIGIN = 'https://api.snaptrade.com';
const PAGE_SIZE = 500;
const MAX_PAGES = 20;
const HISTORY_DAYS = 90;

const record = (value: unknown): Record<string, unknown> =>
  value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {};
const text = (value: unknown) => typeof value === 'string' && value.trim() ? value.trim() : undefined;
const number = (value: unknown) => {
  if (typeof value !== 'number' && !(typeof value === 'string' && /^-?\d+(?:\.\d+)?(?:e[+-]?\d+)?$/i.test(value))) return undefined;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : undefined;
};
const sha256 = (value: string) => createHash('sha256').update(value).digest('hex');
const id = (value: unknown) => typeof value === 'string' && /^[a-z0-9][a-z0-9_-]{0,127}$/i.test(value) ? value : undefined;
const symbol = (value: unknown) => {
  const candidate = text(value);
  return candidate && /^[A-Z0-9][A-Z0-9 ._:/^&+=-]{0,63}$/i.test(candidate) ? candidate.toUpperCase() : undefined;
};

function unexpectedResponse(): InvestmentError {
  return new InvestmentError('The brokerage service returned unexpected data. Please try again.', 502);
}

function rows(value: unknown): unknown[] {
  if (!Array.isArray(value)) throw unexpectedResponse();
  return value;
}

// Recursively sort object keys, leaving array order intact, per SnapTrade's signature spec.
function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  if (value !== null && typeof value === 'object') {
    const obj = record(value);
    return `{${Object.keys(obj).sort().map((key) => `${JSON.stringify(key)}:${canonical(obj[key])}`).join(',')}}`;
  }
  return JSON.stringify(value);
}

export function signSnapTradeRequest(consumerKey: string, path: string, query: string, content: Record<string, unknown> | null) {
  return createHmac('sha256', consumerKey)
    .update(canonical({ content: content && Object.keys(content).length ? content : null, path, query }))
    .digest('base64');
}

class SnapTradeError extends InvestmentError {
  constructor(readonly providerStatus: number) {
    super(
      providerStatus === 429
        ? 'The brokerage service is busy. Please wait a moment and retry.'
        : providerStatus === 401 || providerStatus === 403
          ? 'The brokerage service could not authorize this request. Try reconnecting, or contact support if it continues.'
          : 'The brokerage service could not complete this request. Please try again.',
      providerStatus === 429 ? 429 : 502,
    );
  }
}

const assetClasses: Record<string, string> = {
  stock: 'stock', preferred_stock: 'stock', adr: 'stock', etf: 'etf',
  mutualfund: 'fund', cef: 'fund', crypto: 'crypto', bond: 'bond', option: 'option',
  future: 'future', future_option: 'option', cfd: 'cfd', tokenized_asset: 'tokenized_asset',
};
const valuesByUnit = new Set(['stock', 'preferred_stock', 'adr', 'etf', 'mutualfund', 'cef', 'crypto']);

export function normalizeSnapTradePosition(value: unknown): InvestmentPosition | null {
  const row = record(value);
  const instrument = record(row.instrument);
  const kind = text(instrument.kind);
  const ticker = symbol(instrument.symbol ?? instrument.raw_symbol);
  if (!kind || kind === 'cash' || !ticker) return null;
  const currency = symbol(row.currency);
  const units = number(row.units);
  const price = number(row.price);
  // Neither contract multipliers nor bond/derivative quote conventions are universal.
  const marketValue = valuesByUnit.has(kind) && units !== undefined && price !== undefined && currency
    ? units * price : undefined;
  return {
    symbol: ticker,
    assetClass: Object.hasOwn(assetClasses, kind) ? assetClasses[kind] : 'other',
    ...(marketValue !== undefined && Number.isFinite(marketValue) ? { marketValue } : {}),
    ...(currency ? { currency } : {}),
  };
}

export function normalizeSnapTradeActivity(
  accountId: string, value: unknown, occurrences: Map<string, number>,
): InvestmentActivity | null {
  const row = record(value);
  const date = text(row.date);
  const timeMs = date && /^\d{4}-\d{2}-\d{2}(?:T|$)/.test(date) ? Date.parse(date) : NaN;
  if (!Number.isFinite(timeMs)) return null;
  const time = new Date(timeMs).toISOString();
  const rawType = text(row.type)?.toUpperCase() ?? '';
  const type: InvestmentActivity['type'] =
    ['BUY', 'BUY_TO_OPEN', 'BUY_TO_CLOSE'].includes(rawType) ? 'BUY' :
    ['SELL', 'SELL_TO_OPEN', 'SELL_TO_CLOSE'].includes(rawType) ? 'SELL' :
    ['CONTRIBUTION', 'DEPOSIT'].includes(rawType) ? 'DEPOSIT' :
    rawType === 'WITHDRAWAL' ? 'WITHDRAWAL' : 'OTHER';
  const instrument = record(row.instrument);
  const ticker = instrument.kind === 'cash' ? null : symbol(instrument.symbol ?? instrument.raw_symbol) ?? null;
  const pricedIn = record(row.priced_in);
  const currency = symbol(pricedIn.code ?? pricedIn.symbol);
  const units = number(row.units);
  const price = number(row.price);
  const trade = type === 'BUY' || type === 'SELL';
  const providerId = text(row.transaction_id);
  // SnapTrade may omit a transaction id. Preserve distinct identical fills (same second/price/size).
  const fingerprint = providerId ? '' : sha256(canonical({
    time, rawType, instrument: instrument.id ?? ticker, currency: currency ?? null,
    units: row.units ?? null, price: row.price ?? null, amount: row.amount ?? null,
    fee: row.fee ?? null, description: row.description ?? null,
  }));
  const ordinal = providerId ? 0 : (occurrences.get(fingerprint) ?? 0) + 1;
  if (!providerId) occurrences.set(fingerprint, ordinal);
  return {
    id: `snaptrade:${sha256(JSON.stringify([accountId, providerId ?? fingerprint, ordinal]))}`,
    symbol: ticker,
    type,
    time,
    ...(trade && ticker && units !== undefined ? { quantity: Math.abs(units) } : {}),
    ...(trade && ticker && price !== undefined && currency ? { price } : {}),
    ...(currency ? { currency } : {}),
  };
}

export function createSnapTradeProvider(
  clientId: string, consumerKey: string, fetcher: typeof fetch = fetch,
): InvestmentProvider {
  async function request(
    method: 'GET' | 'POST' | 'DELETE',
    path: string,
    options: {
      user?: ProviderCredentials;
      body?: Record<string, unknown>;
      query?: Record<string, string>;
      signal?: AbortSignal;
    } = {},
  ): Promise<unknown> {
    const query = new URLSearchParams({
      clientId, timestamp: String(Math.floor(Date.now() / 1000)), ...options.user, ...options.query,
    }).toString();
    const content = options.body ?? null;
    const timeout = AbortSignal.timeout(6_000);
    const signal = options.signal ? AbortSignal.any([options.signal, timeout]) : timeout;
    try {
      const response = await fetcher(`${API_ORIGIN}${path}?${query}`, {
        method,
        signal,
        cache: 'no-store',
        redirect: 'error',
        headers: {
          Accept: 'application/json',
          Signature: signSnapTradeRequest(consumerKey, path, query, content),
          ...(content ? { 'Content-Type': 'application/json' } : {}),
        },
        ...(content ? { body: JSON.stringify(content) } : {}),
      });
      if (!response.ok) {
        await response.body?.cancel().catch(() => undefined);
        throw new SnapTradeError(response.status);
      }
      if (method === 'DELETE') {
        await response.body?.cancel().catch(() => undefined);
        return null;
      }
      return await response.json();
    } catch (error) {
      if (error instanceof InvestmentError) throw error;
      if (signal.aborted) {
        throw new InvestmentError('The brokerage service took too long to respond. Please retry.', 504);
      }
      // Fetch errors can include the signed URL; never propagate their messages or causes.
      throw new InvestmentError('The brokerage service is unavailable. Please try again.', 502);
    }
  }

  async function transactions(user: ProviderCredentials, accountId: string, signal: AbortSignal) {
    const seen = new Map<string, InvestmentActivity>();
    const occurrences = new Map<string, number>();
    const path = `/accounts/${encodeURIComponent(accountId)}/transactions`;
    const startDate = new Date(Date.now() - HISTORY_DAYS * 86_400_000).toISOString().slice(0, 10);
    let offset = 0;
    let complete = true;
    for (let page = 0; page < MAX_PAGES; page++) {
      const result = record(await request('GET', path, {
        user, query: { startDate, offset: String(offset), limit: String(PAGE_SIZE) }, signal,
      }));
      const batch = rows(result.data);
      const paging = record(result.pagination);
      const total = number(paging.total);
      if (number(paging.offset) !== offset || total === undefined || !Number.isSafeInteger(total) || total < 0) {
        throw unexpectedResponse();
      }
      for (const row of batch) {
        const activity = normalizeSnapTradeActivity(accountId, row, occurrences);
        if (!activity) complete = false;
        if (activity && !seen.has(activity.id)) seen.set(activity.id, activity);
      }
      offset += batch.length;
      if (offset >= total) return { activities: [...seen.values()], complete };
      if (!batch.length) throw unexpectedResponse();
    }
    throw new InvestmentError('This account has too many recent transactions to sync in one update.', 422);
  }

  return {
    async register(userId) {
      const data = record(await request('POST', '/snapTrade/registerUser', { body: { userId } }));
      const userSecret = text(data.userSecret);
      if (data.userId !== userId || !userSecret) throw unexpectedResponse();
      return { userId, userSecret };
    },
    async start(user, callback, reconnect) {
      const data = record(await request('POST', '/snapTrade/login', {
        user,
        body: { connectionType: 'read', customRedirect: callback, immediateRedirect: true, ...(reconnect ? { reconnect } : {}) },
      }));
      const portal = text(data.redirectURI);
      if (!portal) throw unexpectedResponse();
      const url = URL.canParse(portal) ? new URL(portal) : null;
      if (!url || url.origin !== 'https://app.snaptrade.com' || url.username || url.password) throw unexpectedResponse();
      return url.href;
    },
    async list(user) {
      const connections = new Map<string, Awaited<ReturnType<InvestmentProvider['list']>>[number]>();
      for (const value of rows(await request('GET', '/authorizations', { user }))) {
        const row = record(value);
        const connectionId = id(row.id);
        if (!connectionId || typeof row.disabled !== 'boolean') throw unexpectedResponse();
        const brokerage = record(row.brokerage);
        connections.set(connectionId, {
          id: connectionId,
          name: (text(brokerage.display_name) ?? text(brokerage.name) ?? 'Brokerage').slice(0, 120),
          readOnly: row.type === 'read',
          disabled: row.disabled,
          createdAt: text(row.created_date),
        });
      }
      return [...connections.values()];
    },
    async disconnect(user, connectionId) {
      try {
        await request('DELETE', `/connection/${encodeURIComponent(connectionId)}`, { user });
      } catch (error) {
        if (!(error instanceof SnapTradeError && error.providerStatus === 404)) throw error;
      }
    },
    async refresh(user, connectionId, signal) {
      try {
        await request('POST', `/authorizations/${encodeURIComponent(connectionId)}/refresh`, { user, signal });
        console.info('[snaptrade] refresh scheduled (200)');
      } catch (error) {
        const status = error instanceof SnapTradeError ? error.providerStatus : 'error';
        console.info('[snaptrade] refresh skipped:', status);
        // Real-time plans return 403 and recent refreshes return 429; fall through to read positions.
      }
    },
    async snapshot(user, connectionId, signal) {
      const result = record(await request('GET', `/connections/${encodeURIComponent(connectionId)}/accounts`, { user, signal }));
      const ids = new Set<string>();
      const institutions = new Set<string>();
      const positions: InvestmentPosition[] = [];
      const activities: InvestmentActivity[] = [];
      const valuations: AccountValuation[] = [];
      let allValuationsAvailable = true;
      let pending = false;
      let haveData = false;
      let accountCount = 0;
      for (const value of rows(result.results)) {
        const account = record(value);
        if (account.connection_id !== connectionId) throw unexpectedResponse();
        accountCount++;
        if (account.kind !== 'investment' || account.is_paper === true) continue;
        const accountId = id(account.id);
        if (!accountId) throw unexpectedResponse();
        const institutionAccountId = text(account.institution_account_id);
        const institutionId = text(account.institution_id);
        const identity = institutionAccountId && institutionId ? JSON.stringify([institutionId, institutionAccountId]) : undefined;
        if (ids.has(accountId) || (identity && institutions.has(identity))) continue;
        ids.add(accountId);
        if (identity) institutions.add(identity);
        const status = record(account.sync_status);
        const transactionStatus = record(status.transactions);
        const transactionsPending = transactionStatus.initial_sync_completed === false;
        const positionsPending = status.positions === null && account.status !== 'closed' && account.status !== 'archived';
        pending ||= transactionsPending || positionsPending;
        if (!positionsPending) {
          const result = record(await request('GET', `/accounts/${encodeURIComponent(accountId)}/positions/all`, { user, signal }));
          for (const value of rows(result.results)) {
            const position = normalizeSnapTradePosition(value);
            if (position) positions.push(position);
          }
          console.info('[snaptrade] positions synced:', positions.map((p) => p.symbol));
          haveData = true;
        }
        if (!transactionsPending) {
          const history = await transactions(user, accountId, signal);
          activities.push(...history.activities);
          const valuation = record(account.net_value);
          const amount = number(valuation.amount);
          const currency = text(valuation.currency);
          if (amount === undefined || !currency || !/^[A-Z]{3}$/.test(currency)) allValuationsAvailable = false;
          else valuations.push({
            id: `snaptrade:${sha256(identity ?? accountId)}`,
            amount,
            currency,
            transactionsThrough: history.complete && transactionStatus.initial_sync_completed === true
              ? text(transactionStatus.last_successful_sync) ?? null
              : null,
          });
          haveData = true;
        }
      }
      // An empty connection shortly after a portal return is usually still importing accounts.
      if (!accountCount) return { snapshot: null, pending: true };
      return {
        pending,
        snapshot: haveData || !pending ? {
          updatedAt: new Date().toISOString(),
          positions,
          activities,
          ...(!pending && allValuationsAvailable && valuations.length ? { valuations } : {}),
        } : null,
      };
    },
  };
}
