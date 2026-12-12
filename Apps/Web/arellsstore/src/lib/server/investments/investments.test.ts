import assert from 'node:assert/strict';
import { createHmac, randomBytes } from 'node:crypto';
import { test } from 'node:test';
import { createInvestmentService, investmentOwner } from './service';
import type { InvestmentState, InvestmentStore } from './service';
import { createSnapTradeProvider, normalizeSnapTradeActivity, normalizeSnapTradePosition, signSnapTradeRequest } from './snaptrade';
import { decryptInvestmentState, encryptInvestmentState, parseInvestmentEncryptionKey } from './storage';
import { InvestmentError } from './types';
import type { InvestmentProvider, InvestmentSnapshot, ProviderConnection } from './types';

const email = 'Investor@example.test';
const session = 'mock-signed-session';
const origin = 'https://arells.example';
const investment = { id: 'my-connection', name: 'Test Brokerage', readOnly: true, disabled: false };
const snapshot: InvestmentSnapshot = {
  updatedAt: '2026-12-01T00:00:00.000Z',
  positions: [{ symbol: 'AAPL', assetClass: 'stock' }],
  activities: [{ id: 'trade-1', symbol: 'AAPL', type: 'BUY', time: '2026-12-01T00:00:00.000Z' }],
};

function harness() {
  let version = 0;
  const states = new Map<string, { state: InvestmentState; version: string }>();
  const store: InvestmentStore = {
    async read(owner) { return structuredClone(states.get(owner) ?? null); },
    async write(owner, prior, state) {
      if ((states.get(owner)?.version ?? null) !== prior) return null;
      const current = String(++version);
      states.set(owner, { state: structuredClone(state), version: current });
      return current;
    },
  };
  const mock = {
    remote: [] as ProviderConnection[],
    snapshot: null as InvestmentSnapshot | null,
    pending: true,
    snapshotError: undefined as Error | undefined,
    listError: undefined as Error | undefined,
    callback: '',
    reconnect: undefined as string | undefined,
    registrations: 0,
    deletes: 0,
    deleteError: undefined as Error | undefined,
  };
  const provider: InvestmentProvider = {
    async register(userId) {
      mock.registrations++;
      return { userId, userSecret: 'provider-only' };
    },
    async start(_user, callback, reconnect) {
      mock.callback = callback;
      mock.reconnect = reconnect;
      return 'https://app.snaptrade.com/snapTrade/redeemToken?token=short-lived';
    },
    async list() {
      if (mock.listError) throw mock.listError;
      return mock.remote;
    },
    async disconnect() {
      mock.deletes++;
      if (mock.deleteError) throw mock.deleteError;
    },
    async snapshot() {
      if (mock.snapshotError) throw mock.snapshotError;
      return { pending: mock.pending, snapshot: mock.snapshot };
    },
  };
  const service = createInvestmentService(store, provider);
  const nonce = () => new URL(mock.callback).searchParams.get('state')!;
  const link = async () => {
    await service.start(email, session, origin);
    mock.remote = [investment];
    return service.complete(email, session, nonce(), 'SUCCESS', investment.id);
  };
  return { mock, states, store, provider, service, nonce, link };
}

test('callback binds nonce to the email and exact session, verifies ownership, and succeeds before data arrives', async () => {
  const { mock, states, nonce, service } = harness();
  await service.start(email, session, origin);
  const first = nonce();
  await service.start(email, session, origin);
  const second = nonce();
  assert.notEqual(first, second);
  assert.equal(mock.registrations, 1);
  assert.ok(states.has(investmentOwner(email)));
  assert.equal(investmentOwner(email), investmentOwner(' investor@EXAMPLE.test '));
  assert.notEqual(investmentOwner(email), email);
  mock.remote = [investment];
  assert.equal(await service.complete(email, session, first, 'SUCCESS', investment.id), 'expired');
  assert.equal(await service.complete('other@example.test', session, second, 'SUCCESS', investment.id), 'expired');
  assert.equal(await service.complete(email, 'different-session', second, 'SUCCESS', investment.id), 'expired');
  assert.equal(await service.complete(email, session, second, 'SUCCESS', investment.id), 'connected');
  assert.equal(await service.complete(email, session, second, 'SUCCESS', investment.id), 'expired');
  assert.equal(await service.read(email), null);
  assert.deepEqual(await service.status(email, true), {
    status: 'connected', configured: true, connections: [{ id: investment.id, name: investment.name, status: 'pending' }],
  });
});

test('provider confirmation, not the callback flag, controls admission', async () => {
  const { mock, service, nonce } = harness();
  mock.remote = [investment];
  await service.start(email, session, origin);
  assert.equal(await service.complete(email, session, nonce(), 'SUCCESS', investment.id), 'error');
  assert.deepEqual((await service.status(email, true)).connections, []);
  await service.start(email, session, origin);
  mock.remote = [...mock.remote, { ...investment, id: 'trade-enabled', readOnly: false }];
  assert.equal(await service.complete(email, session, nonce(), 'SUCCESS', 'trade-enabled'), 'error');
  assert.deepEqual((await service.status(email, true)).connections, []);
});

test('a later sync can verify a returned ID after a provider delay', async () => {
  const { mock, service, nonce } = harness();
  await service.start(email, session, origin);
  assert.equal(await service.complete(email, session, nonce(), 'SUCCESS', investment.id), 'pending');
  assert.equal((await service.status(email, true)).status, 'pending');
  mock.remote = [investment];
  mock.snapshot = snapshot;
  mock.pending = false;
  assert.deepEqual(await service.sync(email), snapshot);
  assert.equal((await service.status(email, true)).status, 'connected');
});

test('real account observations produce a return only after transaction coverage catches up', async () => {
  const { mock, service, link } = harness();
  function observation(day: string, amount: number, transactionsThrough: string): InvestmentSnapshot {
    return {
      updatedAt: `${day}T22:00:00.000Z`,
      positions: [{ symbol: 'AAPL', assetClass: 'stock', marketValue: amount - 100, currency: 'USD' }],
      activities: [],
      valuations: [{ id: 'opaque-account', amount, currency: 'USD', transactionsThrough }],
    };
  }
  mock.pending = false;
  mock.snapshot = observation('2026-12-01', 1000, '2026-11-30');
  assert.equal(await link(), 'connected');
  assert.equal((await service.read(email))?.performance, undefined);
  mock.snapshot = observation('2026-12-02', 1050, '2026-12-01');
  assert.equal((await service.sync(email))?.performance, undefined);
  mock.snapshot = observation('2026-12-03', 1100, '2026-12-02');
  const result = await service.sync(email);
  assert.deepEqual(result?.performance, {
    confirmed: true, changePercent: 5, periodStart: '2026-12-01T22:00:00.000Z',
    periodEnd: '2026-12-02T22:00:00.000Z', topContributorSymbol: 'AAPL',
  });
  assert.equal(result?.valuations, undefined);
  await service.disconnect(email, investment.id);
  assert.equal(await service.read(email), null);
});

test('a broken connection must reconnect to the same verified ID', async () => {
  const { mock, service, nonce, link } = harness();
  assert.equal(await link(), 'connected');
  mock.remote = [{ ...investment, disabled: true }];
  await service.sync(email);
  assert.equal((await service.status(email, true)).connections[0].status, 'disabled');
  await service.start(email, session, origin, investment.id);
  assert.equal(mock.reconnect, investment.id);
  mock.remote = [investment, { ...investment, id: 'unrelated' }];
  assert.equal(await service.complete(email, session, nonce(), 'SUCCESS', 'unrelated'), 'error');
  mock.remote = [{ ...investment, disabled: true }];
  await service.start(email, session, origin, investment.id);
  mock.remote = [investment];
  assert.equal(await service.complete(email, session, nonce(), 'SUCCESS', investment.id), 'connected');
});

test('failed and partial imports preserve the prior snapshot; disconnect clears local data before retrying deletion', async () => {
  const { mock, service, link } = harness();
  mock.snapshot = snapshot;
  mock.pending = false;
  assert.equal(await link(), 'connected');
  mock.snapshotError = new InvestmentError('Temporary provider error', 502);
  assert.deepEqual(await service.sync(email), snapshot);
  assert.equal((await service.status(email, true)).connections[0].status, 'stale');
  mock.snapshotError = undefined;
  mock.pending = true;
  mock.snapshot = { ...snapshot, activities: [] };
  assert.deepEqual(await service.sync(email), snapshot);
  mock.deleteError = new InvestmentError('Temporary provider error', 502);
  await assert.rejects(service.disconnect(email, investment.id), /Removed locally/);
  assert.equal(await service.read(email), null);
  assert.deepEqual((await service.status(email, true)).connections, []);
  mock.deleteError = undefined;
  await service.sync(email);
  assert.equal(mock.deletes, 2);
  await service.sync(email);
  assert.equal(mock.deletes, 2);
  assert.equal(await service.read(email), null);
});

test('simultaneous mutations across service instances cannot register twice', async () => {
  const { service, store, provider, mock } = harness();
  const other = createInvestmentService(store, provider);
  const results = await Promise.allSettled([service.start(email, session, origin), other.start(email, session, origin)]);
  assert.equal(mock.registrations, 1);
  assert.equal(results.filter(({ status }) => status === 'fulfilled').length, 1);
  const rejected = results.find((result): result is PromiseRejectedResult => result.status === 'rejected');
  assert.equal(rejected?.reason.status, 409);
});

test('disconnect can win during an in-flight sync without resurrecting its data', async () => {
  const { service, store, provider, link } = harness();
  assert.equal(await link(), 'connected');
  let markStarted!: () => void;
  const started = new Promise<void>((resolve) => { markStarted = resolve; });
  let finish!: () => void;
  const finishFetch = new Promise<void>((resolve) => { finish = resolve; });
  provider.snapshot = async () => {
    markStarted();
    await finishFetch;
    return { snapshot, pending: false };
  };
  const other = createInvestmentService(store, provider);
  const syncing = service.sync(email);
  await started;
  await assert.rejects(other.sync(email), /in progress/);
  await other.disconnect(email, investment.id);
  finish();
  await assert.rejects(syncing, /in progress/);
  assert.equal(await service.read(email), null);
  assert.deepEqual((await service.status(email, true)).connections, []);
});

test('storage encrypts secrets and verifies the owner scope and ciphertext', () => {
  const key = randomBytes(32);
  assert.deepEqual(parseInvestmentEncryptionKey(key.toString('base64')), key);
  assert.equal(parseInvestmentEncryptionKey('outside-the-format'), null);
  const state = { connections: [], credentials: { userId: 'private-id', userSecret: 'private-key' } };
  const objectName = investmentOwner(email);
  const ciphertext = encryptInvestmentState(state, key, objectName);
  assert.ok(!ciphertext.includes('private-key'));
  assert.deepEqual(decryptInvestmentState(ciphertext, key, objectName), state);
  assert.throws(() => decryptInvestmentState(ciphertext, key, investmentOwner('other@example.test')));
  const tampered = Buffer.from(ciphertext);
  tampered[tampered.length - 1] ^= 1;
  assert.throws(() => decryptInvestmentState(tampered, key, objectName));
});

test('request signing uses the root path, exact query bytes, and recursively canonical body', () => {
  const query = 'clientId=mock&timestamp=123&userSecret=a%2Bb%3D';
  const body = { z: [{ z: true, a: 1 }], a: 'value' };
  const canonical = '{"content":{"a":"value","z":[{"a":1,"z":true}]},"path":"/snapTrade/login","query":"' + query + '"}';
  const signature = createHmac('sha256', 'mock-key').update(canonical).digest('base64');
  assert.equal(signSnapTradeRequest('mock-key', '/snapTrade/login', query, body), signature);
  assert.equal(signSnapTradeRequest('mock-key', '/authorizations', query, {}), signSnapTradeRequest('mock-key', '/authorizations', query, null));
});

test('adapter sends read-only portal settings, pages transactions, and ignores paper/noninvestment accounts', async () => {
  const getRequests: string[] = [];
  const completed = {
    transaction_id: 'transaction-1', type: 'SELL_TO_CLOSE', date: '2026-12-01T15:00:00Z',
    instrument: { kind: 'stock', symbol: 'AAPL' }, priced_in: { kind: 'cash', code: 'USD' }, units: '-2', price: '10.05',
  };
  const fetcher: typeof fetch = async (input, init) => {
    const url = new URL(String(input));
    const path = url.pathname;
    assert.equal(url.origin, 'https://api.snaptrade.com');
    assert.equal(new Headers(init?.headers).get('signature'), signSnapTradeRequest(
      'key', path, url.search.slice(1), init?.body ? JSON.parse(String(init.body)) : null,
    ));
    if (path === '/snapTrade/login') {
      assert.deepEqual(JSON.parse(String(init?.body)), {
        connectionType: 'read', customRedirect: 'https://arells.example/return', immediateRedirect: true, reconnect: investment.id,
      });
      return Response.json({ redirectURI: 'https://app.snaptrade.com/snapTrade/redeemToken?token=short-lived' });
    }
    if (path === '/connections/my-connection/accounts') {
      return Response.json({ results: [
        { kind: 'deposit', id: 'cash', connection_id: investment.id },
        { kind: 'investment', id: 'paper', is_paper: true, connection_id: investment.id },
        {
          kind: 'investment', id: 'trade', connection_id: investment.id,
          net_value: { amount: 1020.1, currency: 'USD' },
          sync_status: { transactions: { initial_sync_completed: true, last_successful_sync: '2026-12-01' } },
        },
      ] });
    }
    getRequests.push(path);
    if (path === '/accounts/trade/positions/all') {
      return Response.json({ results: [
        { instrument: { kind: 'stock', symbol: 'AAPL' }, units: '2', price: '10.05', currency: 'USD' },
        { instrument: { kind: 'cash', code: 'USD' }, units: '9000', price: '1', currency: 'USD' },
      ] });
    }
    assert.equal(path, '/accounts/trade/transactions');
    const offset = Number(url.searchParams.get('offset'));
    const data = offset === 0 ? [completed, completed] : [{ ...completed, transaction_id: 'new-id', type: 'CONTRIBUTION', instrument: null }];
    return Response.json({ data, pagination: { offset, total: 3 } });
  };
  const provider = createSnapTradeProvider('id', 'key', fetcher);
  const credentials = { userId: 'user-id', userSecret: 'not-for-browser' };
  const link = await provider.start(credentials, `${origin}/return`, investment.id);
  assert.ok(!link.includes(credentials.userSecret));
  const result = await provider.snapshot(credentials, investment.id, AbortSignal.timeout(1_000));
  assert.deepEqual(getRequests, ['/accounts/trade/positions/all', '/accounts/trade/transactions', '/accounts/trade/transactions']);
  assert.deepEqual(result.snapshot?.positions, [{ symbol: 'AAPL', assetClass: 'stock', marketValue: 20.1, currency: 'USD' }]);
  assert.deepEqual(result.snapshot?.activities.map(({ id: _id, ...activity }) => activity), [
    { type: 'SELL', symbol: 'AAPL', time: '2026-12-01T15:00:00.000Z', quantity: 2, price: 10.05, currency: 'USD' },
    { type: 'DEPOSIT', symbol: null, time: '2026-12-01T15:00:00.000Z', currency: 'USD' },
  ]);
  assert.deepEqual(result.snapshot?.valuations?.map(({ id: _id, ...valuation }) => valuation),
    [{ amount: 1020.1, currency: 'USD', transactionsThrough: '2026-12-01' }]);
  assert.equal(result.snapshot?.performance, undefined);
});

test('normalization avoids unsupported valuations and keeps separate ID-less fills', () => {
  assert.deepEqual(normalizeSnapTradePosition({
    instrument: { kind: 'option', symbol: 'AAPL 261218C00100000' }, units: '2', price: '10.05', currency: 'USD',
  }), { symbol: 'AAPL 261218C00100000', assetClass: 'option', currency: 'USD' });
  const fills = new Map<string, number>();
  const raw = { type: 'BUY', date: '2026-12-01', instrument: { symbol: 'MSFT' } };
  const first = normalizeSnapTradeActivity('account', raw, fills);
  assert.ok(first?.id);
  assert.notEqual(first.id, normalizeSnapTradeActivity('account', raw, fills)?.id);
  assert.equal(first.id, normalizeSnapTradeActivity('account', raw, new Map())?.id);
});
