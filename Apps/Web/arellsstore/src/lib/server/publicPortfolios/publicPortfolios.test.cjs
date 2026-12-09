const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const ts = require('typescript');

function loader(overrides = {}) {
  const cache = new Map();
  function load(file) {
    const filename = path.resolve(__dirname, `${file}.ts`);
    if (cache.has(filename)) return cache.get(filename);
    const exports = {};
    cache.set(filename, exports);
    const { outputText } = ts.transpileModule(fs.readFileSync(filename, 'utf8'), {
      compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
      fileName: filename,
    });
    new Function('exports', 'require', outputText)(exports, (id) => overrides[id] ??
      (id.startsWith('.') ? load(path.resolve(path.dirname(filename), id)) : require(id)));
    return exports;
  }
  return load;
}

const normalize = loader()('./normalize');
const { HOUR } = normalize;
const DAY = 24 * HOUR;
const now = Date.parse('2026-12-09T12:15:00Z');
const address = '0x1111111111111111111111111111111111111111';
const ledger = (time, delta) => ({ time, delta: { vault: address, user: 'not persisted', ...delta } });
const curve = (start, end, equityStart, pnl, cash = 0) => {
  const mid = start + (end - start) / 2;
  return {
    accountValueHistory: [
      [start, `${equityStart}`], ...Array.from({ length: 5 }, (_, i) => [start + (i + 1) * (mid - start) / 6, `${equityStart}`]),
      [mid, `${equityStart + cash}`], ...Array.from({ length: 5 }, (_, i) => [mid + (i + 1) * (end - mid) / 6, `${equityStart + cash}`]),
      [end, `${equityStart + cash + pnl}`],
    ],
    pnlHistory: [
      [start, '0.0'], ...Array.from({ length: 5 }, (_, i) => [start + (i + 1) * (mid - start) / 6, '0.0']),
      [mid, '0.0'], ...Array.from({ length: 5 }, (_, i) => [mid + (i + 1) * (end - mid) / 6, '0.0']),
      [end, `${pnl}`],
    ],
  };
};
const metadata = {
  tokens: [{ index: 0, name: 'USDC' }, { index: 1, name: 'PURR' }, { index: 150, name: 'HYPE' }],
  universe: [{ index: 0, name: 'PURR/USDC', tokens: [1, 0] }, { index: 107, name: '@107', tokens: [150, 0] }],
};

test('daily figures reconcile deposit and net-withdrawal cash; the denominator is flow weighted', () => {
  const start = now - DAY;
  const window = normalize.readPortfolio([['day', curve(start, now, 100, 8, 24)]], now).dailyWindow;
  const flows = [
    ledger(start + DAY / 4, { type: 'vaultDeposit', usdc: '30' }),
    ledger(start + DAY / 2, { type: 'vaultWithdraw', requestedUsd: '11', netWithdrawnUsd: '6', commission: '5' }),
  ];
  const result = normalize.dailyPerformance(window, flows, address);
  assert.equal(result.amount, 8);
  assert.equal(result.performance.changePercent, 800 / 119.5);
  assert.equal(result.performance.periodStart, new Date(start).toISOString());
  assert.equal(result.performance.periodEnd, new Date(now).toISOString());
  assert.equal(normalize.dailyPerformance(window, [], address), null);
  assert.equal(normalize.dailyPerformance(window, Array(500).fill(flows[0]), address), null);
  assert.equal(normalize.dailyPerformance(window, [...flows, ledger(now - 1, { type: 'send' })], address), null);
  assert.equal(normalize.dailyPerformance(window, [...flows, ledger(start, { type: 'vaultDeposit', usdc: '1' })], address), null);
});

test('missing span, missing opening equity, a long gap, or mismatched timestamps are not daily evidence', () => {
  for (const [span, equity] of [[DAY / 2, 100], [DAY, 0]]) {
    assert.equal(normalize.readPortfolio([['day', curve(now - span, now, equity, 1)]], now).dailyWindow, null);
  }
  const sparse = {
    accountValueHistory: [[now - DAY, '100'], [now, '101']],
    pnlHistory: [[now - DAY, '0'], [now, '1']],
  };
  assert.equal(normalize.readPortfolio([['day', sparse]], now).dailyWindow, null);
  sparse.pnlHistory[0][0] += 1;
  assert.throws(() => normalize.readPortfolio([['day', sparse]], now), /Unavailable/);
  assert.throws(() => normalize.readPortfolio([['day', curve(now - 2 * DAY, now - DAY, 100, 1)]], now), /Stale/);
  const parsed = normalize.readPortfolio([['day', curve(now - DAY, now, 100, 4)], ['allTime', curve(now - 400 * DAY, now, 20, 84)]], now);
  assert.equal(parsed.pnlUsd['3mnth'], null);
  assert.equal(parsed.pnlUsd['1yr'], null);
});

test('completed days use actual near-midnight marks and long ranges use only adequately covered history', () => {
  const midnight = Date.parse('2026-12-09T00:00:00Z');
  const week = curve(midnight - DAY + HOUR / 3, midnight + HOUR / 2, 100, -8);
  const points = [now - 370 * DAY, now - 364 * DAY,
    ...Array.from({ length: 25 }, (_, i) => now - (351 - i * 14) * DAY), now - 90 * DAY, now]
    .sort((a, b) => a - b);
  const allTime = {
    accountValueHistory: points.map((time) => [time, 1000]),
    pnlHistory: points.map((time, i) => [time, i * 3]),
  };
  const windows = [['day', curve(now - DAY, now, 100, 4)], ['week', week], ['allTime', allTime]];
  const parsed = normalize.readPortfolio(windows, now);
  assert.equal(parsed.discussionDay, '2026-12-08');
  assert.equal(parsed.discussionWindow.start.time, midnight - DAY + HOUR / 3);
  assert.equal(parsed.discussionWindow.end.time, midnight + HOUR / 2);
  assert.equal(normalize.dailyPerformance(parsed.discussionWindow, [], address).performance.changePercent, -8);
  for (const [range, time] of [['1yr', now - 364 * DAY], ['3mnth', now - 90 * DAY]]) {
    assert.equal(parsed.pnlUsd[range], (points.length - 1 - points.indexOf(time)) * 3);
    assert.equal(parsed.pnlPeriods[range].periodStart, new Date(time).toISOString());
  }
});

test('fills preserve spot and derivatives, direction flips, and no fabricated outcomes', () => {
  const spot = normalize.readSpotMeta(metadata);
  const f = (tid, coin, dir, side) => ({ tid, coin, dir, side, time: now - 1, sz: '1.2', closedPnl: '-2.1', hash: 'discard' });
  const raw = [
    f(1, '@107', 'Buy', 'B'), f(2, 'PURR/USDC', 'Sell', 'A'), f(3, 'HYPE', 'Open Long', 'B'),
    f(4, 'BTC', 'Long > Short', 'A'), f(5, 'xyz:XYZ100', 'Close Short', 'B'),
    f(6, '@999', 'Sell', 'A'), f(7, 'BTC', 'Open Long', 'A'), f(8, 'BTC', 'Liquidation', 'A'),
  ];
  const fills = normalize.normalizeFills(raw, spot, address, now);
  assert.deepEqual(fills.map(({ symbol, action, realizedPnlUsd }) => [symbol, action, realizedPnlUsd]), [
    ['HYPE/USDC (spot)', 'bought', null],
    ['PURR/USDC (spot)', 'sold', null],
    ['HYPE (perp)', 'opened-long', null],
    ['BTC (perp)', 'closed-long', -2.1],
    ['BTC (perp)', 'opened-short', null],
    ['xyz:XYZ100 (perp)', 'closed-short', null],
  ]);
  assert.equal(new Set(fills.map(({ id }) => id)).size, fills.length);
  assert.equal(normalize.mergeTrades(fills, [...fills, { ...fills[0], id: 'expired', occurredAt: new Date(now - 20 * DAY).toISOString() }], now).length, fills.length);
  assert.doesNotMatch(JSON.stringify(fills), /discard/);
  assert.deepEqual(normalize.normalizeHoldings(
    { balances: [{ token: 0, total: '1200.0' }, { token: 150, total: '2.0' }] },
    [{ assetPositions: [{ position: { coin: 'HYPE', szi: '-2', positionValue: '50' } }] }], spot,
  ), [{ symbol: 'HYPE (perp)', tone: 'derivative' }, { symbol: 'HYPE (spot)', tone: 'crypto' }]);
  const after = Array.from({ length: 310 }, (_, index) => ({
    ...fills[0], id: `recent-${index}`, occurredAt: new Date(now - 9).toISOString(),
  }));
  const before = { ...fills[0], id: 'before-close', occurredAt: new Date(now - HOUR).toISOString() };
  const merged = normalize.mergeTrades([], [...after, before], now, new Date(now - 10).toISOString());
  assert.equal(merged.length, normalize.MAX_SAVED_TRADES);
  assert.equal(merged.at(-1), before);
});

function memoryS3() {
  const entries = new Map();
  let version = 0;
  let failLatestFor = null;
  const request = (work, prior = () => {}) => ({
    httpRequest: { headers: {} },
    abort() {},
    on(name, listener) { if (name === 'build') this.build = listener; },
    async promise() {
      this.build?.();
      prior();
      return work(this.httpRequest.headers);
    },
  });
  const io = {
    getObject: ({ Key }) => request(() => {
      if (!entries.has(Key)) throw { statusCode: 404 };
      return entries.get(Key);
    }),
    putObject: ({ Key, Body, IfNoneMatch }) => request((headers) => {
      const current = entries.get(Key);
      if (failLatestFor && Key.includes(`/${failLatestFor}/`) && Key.endsWith('/latest.json')) {
        failLatestFor = null;
        throw { statusCode: 503 };
      }
      if (current ? current.ETag !== headers['If-Match'] : IfNoneMatch !== '*') throw { statusCode: 412 };
      entries.set(Key, { Body: Buffer.from(Body), ETag: `"${version++}"` });
      return {};
    }),
  };
  return { entries, io, failLatestOnce: (handle) => { failLatestFor = handle; } };
}

test('S3 scheduler completes the hourly roster, repairs a partial write and suppresses duplicate provider runs', async () => {
  const s3 = memoryS3();
  const load = loader({
    '../awsS3': { getServerS3: () => s3.io, isMissingS3Object: (err) => err?.statusCode === 404 },
    '../s3Bucket': { s3BucketNameOrThrow: () => 'no-real-bucket' },
  });
  const api = load('../publicPortfolios');
  const roster = api.listPublicPortfolioAgents();
  const stable = roster[0].handle;
  assert.equal(roster.length, 20);
  assert.equal(new Set(roster.map((p) => p.sourceUrl)).size, 20);
  assert.ok(roster.every((p) => p.handle.startsWith('market-') && fs.existsSync(path.resolve(__dirname, '../../../../public', '.' + p.avatarUrl))));
  assert.equal(api.getPublicPortfolioAgentByHandle(stable.toUpperCase()), roster[0]);
  assert.equal(api.getPublicPortfolioAgentByHandle('missing'), null);
  const savedFetch = global.fetch;
  const savedClock = Date.now;
  let clock = now;
  let upstreamFailure = false;
  let portfolioRequests = 0;
  Date.now = () => clock;
  global.fetch = async (url, opts) => {
    assert.equal(url, 'https://api.hyperliquid.xyz/info');
    assert.equal(opts.method, 'POST');
    const { type, user } = JSON.parse(opts.body);
    let response;
    switch (type) {
      case 'spotMeta': response = metadata; break;
      case 'perpDexs': response = [null, { name: 'xyz' }]; break;
      case 'portfolio':
        portfolioRequests++;
        if (upstreamFailure && roster[0].sourceUrl.endsWith(user)) return new Response('unavailable', { status: 503 });
        response = [['day', curve(clock - DAY, clock, 100, 1)]];
        break;
      case 'clearinghouseState': response = { assetPositions: [] }; break;
      case 'spotClearinghouseState': response = { balances: [] }; break;
      case 'userFills': response = [{ tid: 23, coin: 'BTC', dir: 'Open Long', side: 'B', time: clock - 10_000, sz: '1' }]; break;
      case 'userNonFundingLedgerUpdates': response = []; break;
      default: assert.fail(`Unexpected public endpoint: ${type}`);
    }
    return Response.json(response);
  };
  try {
    s3.failLatestOnce(stable);
    const results = await Promise.all([api.syncPublicPortfolioSnapshots(), api.syncPublicPortfolioSnapshots()]);
    assert.equal(results.filter((r) => r.status === 'partial').length, 1);
    assert.equal(results.filter((r) => r.status === 'busy' || r.status === 'cooled-down').length, 1);
    assert.equal(portfolioRequests, 4);
    assert.equal(await api.readPublicPortfolioSnapshot(stable), null);
    for (let i = 0; i < 5; i++) {
      clock += 5 * 60_000;
      assert.equal((await api.syncPublicPortfolioSnapshots()).status, 'synced');
    }
    assert.equal((await api.syncPublicPortfolioSnapshots()).status, 'complete');
    assert.equal(portfolioRequests, 20);
    assert.equal([...s3.entries.keys()].filter((key) => key.includes('/hourly/')).length, 20);
    const snapshot = await api.readPublicPortfolioSnapshot(stable);
    assert.equal(snapshot.pnlUsd['24hr'], 1);
    assert.equal(snapshot.trades.length, 1);
    assert.equal(snapshot.observedAt, new Date(now).toISOString());
    clock += HOUR;
    upstreamFailure = true;
    assert.equal((await api.syncPublicPortfolioSnapshots()).status, 'partial');
    assert.deepEqual(await api.readPublicPortfolioSnapshot(stable), snapshot);
    clock += 6 * HOUR;
    assert.equal(await api.readPublicPortfolioSnapshot(stable), null);
  } finally {
    Date.now = savedClock;
    global.fetch = savedFetch;
  }
});
