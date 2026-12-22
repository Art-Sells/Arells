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
    assert.equal(parsed.pnlPercent[range], parsed.pnlUsd[range] / 10);
    assert.equal(parsed.pnlPeriods[range].periodStart, new Date(time).toISOString());
  }
});

test('weekly or fortnightly lifetime samples still give three months, and a younger vault reports its whole history', () => {
  const lifetime = (times) => ({
    accountValueHistory: times.map((time) => [time, 1000]),
    pnlHistory: times.map((time, i) => [time, i * 5]),
  });
  const weekly = Array.from({ length: 30 }, (_, i) => now - (29 - i) * 7 * DAY + 3.5 * DAY).filter((time) => time < now);
  weekly.push(now);
  const day = ['day', curve(now - DAY, now, 100, 4)];
  const quarter = normalize.readPortfolio([day, ['allTime', lifetime(weekly)]], now);
  const start = weekly.find((time) => Math.abs(time - (now - 90 * DAY)) <= 3.5 * DAY);
  assert.equal(quarter.pnlPeriods['3mnth'].periodStart, new Date(start).toISOString());
  assert.equal(quarter.pnlUsd['3mnth'], (weekly.length - 1 - weekly.indexOf(start)) * 5);

  const fortnightly = Array.from({ length: 60 }, (_, i) => now - (59 - i) * 14 * DAY - 13 * DAY + 2 * HOUR);
  fortnightly.push(now);
  const older = normalize.readPortfolio([day, ['allTime', lifetime(fortnightly)]], now);
  const nearest = now - 97 * DAY + 2 * HOUR;
  assert.equal(older.pnlPeriods['3mnth'].periodStart, new Date(nearest).toISOString());
  assert.equal(older.pnlUsd['3mnth'], (fortnightly.length - 1 - fortnightly.indexOf(nearest)) * 5);
  assert.notEqual(older.pnlUsd['1yr'], null);

  const young = Array.from({ length: 21 }, (_, i) => now - (20 - i) * 7 * DAY);
  const parsed = normalize.readPortfolio([day, ['allTime', lifetime(young)]], now);
  assert.equal(parsed.pnlUsd['1yr'], (young.length - 1) * 5);
  assert.equal(parsed.pnlPeriods['1yr'].periodStart, new Date(young[0]).toISOString());
  assert.notEqual(parsed.pnlUsd['3mnth'], null);
});

const fund = loader()('./fund');
const bar = (date, close) => [Date.parse(`${date}T00:00:00Z`), close];
const bars = (...rows) => ({ symbol: 'CGDV', resolution: '1d', data: rows.map(([date, close]) => bar(date, close)) });

test('fund closes keep their trading date, wait for the New York close and must be recent', () => {
  assert.equal(new Date(fund.marketClose('2026-07-01')).toISOString(), '2026-07-01T20:00:00.000Z');
  assert.equal(new Date(fund.marketClose('2026-12-09')).toISOString(), '2026-12-09T21:00:00.000Z');
  const closes = fund.readFundCloses(bars(['2026-12-07', 100], ['2026-12-08', 101], ['2026-12-09', 102]), now);
  assert.deepEqual(closes.map(({ date, time }) => [date, new Date(time).toISOString()]), [
    ['2026-12-07', '2026-12-07T21:00:00.000Z'], ['2026-12-08', '2026-12-08T21:00:00.000Z'],
  ]);
  const early = { data: [bar('2026-12-03', null), bar('2026-12-04', null), bar('2026-12-07', 100), bar('2026-12-08', 101)] };
  assert.deepEqual(fund.readFundCloses(early, now).map(({ date }) => date), ['2026-12-07', '2026-12-08']);
  assert.throws(() => fund.readFundCloses(bars(['2026-11-20', 100], ['2026-11-23', 101]), now), /Stale/);
  assert.throws(() => fund.readFundCloses(bars(['2026-12-08', 100], ['2026-12-07', 101]), now), /Unordered/);
  assert.throws(() => fund.readFundCloses(bars(['2026-12-08', 100]), now), /Unavailable/);
  assert.throws(() => fund.readFundCloses({ data: [bar('2026-12-07', 100), bar('2026-12-08', 0)] }, now), /Invalid/);
  assert.throws(() => fund.readFundCloses({ status: 'OK', results: [] }, now), /Invalid/);
});

test('fund returns use the close before each boundary, a young fund reports its whole history, and weekends step back to the last session', () => {
  const daily = [];
  for (let time = Date.parse('2026-06-01T12:00:00Z'); time <= Date.parse('2026-12-08T12:00:00Z'); time += DAY) {
    const day = new Date(time).getUTCDay();
    if (day !== 0 && day !== 6) daily.push([new Date(time).toISOString().slice(0, 10), 100 + daily.length]);
  }
  const closes = fund.readFundCloses(bars(...daily), now);
  const at = (date) => closes.find((close) => close.date === date).close;
  const returns = fund.fundReturns(closes, now);
  const last = at('2026-12-08');
  assert.equal(returns.pnlPercent['24hr'], (last / at('2026-12-07') - 1) * 100);
  assert.equal(returns.pnlPercent['1wk'], (last / at('2026-12-01') - 1) * 100);
  // 30 days before Tuesday, December 8 is Sunday, November 8: the Friday close stands in.
  assert.equal(returns.pnlPercent['1mnth'], (last / at('2026-11-06') - 1) * 100);
  assert.equal(returns.pnlPeriods['1mnth'].periodStart, '2026-11-06T21:00:00.000Z');
  assert.equal(returns.pnlPercent['1yr'], (last / at('2026-06-01') - 1) * 100);
  assert.equal(returns.pnlPeriods['1yr'].periodStart, '2026-06-01T20:00:00.000Z');
  assert.equal(returns.discussionDay, '2026-12-08');
  assert.equal(returns.discussionPerformance.changePercent, returns.pnlPercent['24hr']);
  assert.equal(returns.discussionPerformance.periodStart, '2026-12-08T00:00:00.000Z');
  assert.equal(returns.discussionPerformance.periodEnd, '2026-12-09T00:00:00.000Z');
  assert.deepEqual(Object.values(returns.pnlUsd), [null, null, null, null, null]);
  const withAum = fund.fundReturns(closes, now, 50_000_000);
  const r24 = withAum.pnlPercent['24hr'] / 100;
  const r1w = withAum.pnlPercent['1wk'] / 100;
  assert.equal(withAum.pnlUsd['24hr'], 50_000_000 * (r24 / (1 + r24)));
  assert.equal(withAum.pnlUsd['1wk'], 50_000_000 * (r1w / (1 + r1w)));
  assert.equal(fund.readStockFitNetAssets([{ reportDate: '2026-09-30', netAssets: 12_000_000 }]), 12_000_000);
  assert.equal(fund.readStockFitNetAssets([{ netAssets: 0 }, { netAssets: 9_000_000 }]), 9_000_000);
  assert.equal(fund.readStockFitNetAssets([]), null);
  assert.equal(fund.fundSnapshotNeedsDollars(withAum), false);
  assert.equal(fund.fundSnapshotNeedsDollars(returns), true);
  assert.equal(fund.withFundDollarReturns(returns, 10_000).pnlUsd['24hr'], 10_000 * (r24 / (1 + r24)));
  const sunday = Date.parse('2026-12-07T03:00:00Z');
  const weekend = fund.fundReturns(fund.readFundCloses(bars(...daily.filter(([date]) => date <= '2026-12-04')), sunday), sunday);
  // Saturday and Sunday have no session; the discussion day is Friday's move, two days back.
  assert.equal(weekend.discussionDay, '2026-12-04');
  assert.equal(weekend.discussionPerformance.periodStart, '2026-12-04T00:00:00.000Z');
  assert.equal(weekend.discussionPerformance.periodEnd, '2026-12-05T00:00:00.000Z');
  assert.equal(weekend.discussionLookbackDays, 2);
  assert.equal(returns.discussionLookbackDays, 0);
});

test('ARK files give holdings and actual trades; other funds infer trades only beyond the creation and redemption flow', () => {
  const ark = fund.readArkHoldings({ date_to: '2026-12-08', holdings: [
    { date: '2026-12-07', ticker: 'OLD', shares: 1, weight: 50 },
    { date: '2026-12-08', ticker: 'tsla', shares: 10, weight: 9 },
    { date: '2026-12-08', ticker: 'ANT', shares: 4, weight: 12 },
    { date: '2026-12-08', ticker: '', shares: 4, weight: 3 },
  ] });
  assert.equal(ark.reportDate, '2026-12-08');
  assert.deepEqual(fund.fundBadges(ark.holdings), [
    { symbol: 'ANT', tone: 'stock', name: 'ANT' },
    { symbol: 'TSLA', tone: 'stock', name: 'Tesla' },
  ]);
  const ranked = fund.readArkHoldings({ date_to: '2026-12-08', holdings: [
    { date: '2026-12-08', ticker: 'AAA', shares: 1, weight: 1 },
    { date: '2026-12-08', ticker: 'BBB', shares: 1, weight: 9 },
    { date: '2026-12-08', ticker: 'CCC', shares: 1, weight: 8 },
    { date: '2026-12-08', ticker: 'DDD', shares: 1, weight: 7 },
    { date: '2026-12-08', ticker: 'EEE', shares: 1, weight: 6 },
    { date: '2026-12-08', ticker: 'FFF', shares: 1, weight: 5 },
    { date: '2026-12-08', ticker: 'GGG', shares: 1, weight: 4 },
  ] });
  assert.deepEqual(fund.fundBadges(ranked.holdings).map(({ symbol }) => symbol),
    ['BBB', 'CCC', 'DDD', 'EEE', 'FFF', 'GGG', 'AAA']);
  const trades = fund.readArkTrades({ trades: [
    { date: '2026-12-08', ticker: 'TSLA', direction: 'Sell', shares: 5 },
    { date: '2026-11-01', ticker: 'TSLA', direction: 'Buy', shares: 5 },
    { date: '2026-12-08', ticker: 'NVDA', direction: 'Hold', shares: 5 },
  ] }, 'ARKK', now);
  assert.deepEqual(trades.map(({ symbol, action, occurredAt, realizedPnlUsd }) => [symbol, action, occurredAt, realizedPnlUsd]),
    [['TSLA', 'sold', '2026-12-08T21:00:00.000Z', null], ['TSLA', 'bought', '2026-11-01T21:00:00.000Z', null]]);

  const file = (date, rows, complete = true) => ({
    reportDate: date, complete, holdings: rows.map(([ticker, shares, weight]) => ({ ticker, shares, weight })),
  });
  const before = fund.fundPositions(file('2026-12-07', [['A', 100, 10], ['B', 100, 10], ['C', 100, 10], ['D', 100, 10], ['E', 100, 10], ['GONE', 50, 1]]));
  const inflow = file('2026-12-08', [['A', 110, 10], ['B', 110, 10], ['C', 110, 10], ['D', 110, 10], ['E', 143, 13], ['NEW', 20, 2]]);
  assert.deepEqual(fund.tradesFromPositions(before, inflow, 'CGDV', now).map(({ symbol, action }) => [symbol, action]),
    [['E', 'bought'], ['NEW', 'bought'], ['GONE', 'sold']]);
  assert.deepEqual(fund.tradesFromPositions(before, { ...inflow, complete: false }, 'CGDV', now).map(({ symbol }) => symbol), ['E']);
  const scaled = file('2026-12-08', [['A', 90, 10], ['B', 90, 10], ['C', 90, 10], ['D', 90, 10], ['E', 90, 10], ['GONE', 45, 1]]);
  assert.deepEqual(fund.tradesFromPositions(before, scaled, 'CGDV', now), []);
  assert.deepEqual(fund.tradesFromPositions(before, file('2026-12-07', inflow.holdings.map((h) => [h.ticker, h.shares, h.weight])), 'CGDV', now), []);
});

test('StockFit files keep stocks, including foreign listings, and leave out every issuer’s cash rows', () => {
  const row = (ticker, title, name, pctVal, balance = 100) => ({ ticker, title, name, pctVal, balance, units: 'NS' });
  const parsed = fund.readStockFitHoldings({ page: 1, pageSize: 100, totalPages: 1, totalResults: 8, reportDate: '2026-12-09', data: [
    row('MSFT', 'Equity', 'MICROSOFT CORP COMMON STOCK USD.00000625', 5.29, 4380384),
    row('CMQXX', 'Cash & Equivalent', 'CAPITAL GROUP CENTRAL CASH FUN CAPITAL GROUP CNTRL CSH M', 3.31),
    row('JIMXX', 'MONEY MARKET', 'JPMORGAN PRIME MONEY', 2.84),
    row('XTSLA', undefined, 'BLK CSH FND TREASURY SL AGENCY', 3.08),
    row('USD', undefined, 'USD CASH', 0.36),
    row('IDXX', 'LT', 'IDEXX LABORATORIES INC COMMON STOCK USD.1', 0.2),
    row('FCFS', 'Equity', 'FIRSTCASH HOLDINGS INC COMMON STOCK USD.01', 0.3),
    row('A005930', 'FOREIGN COMMON STOCK', 'SAMSUNG ELECTRONICS CO LTD', 4.1),
  ] });
  assert.equal(parsed.reportDate, '2026-12-09');
  assert.equal(parsed.complete, true);
  assert.deepEqual(parsed.holdings.map(({ ticker }) => ticker), ['MSFT', 'A005930', 'FCFS', 'IDXX']);
  assert.equal(parsed.holdings[0].shares, 4380384);
  const firstPage = fund.readStockFitHoldings({ totalResults: 2544, reportDate: '2026-12-09', data: [row('AAPL', undefined, 'APPLE INC', 6)] });
  assert.equal(firstPage.complete, false);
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
  assert.equal(normalize.mergeTrades(fills, [...fills, { ...fills[0], id: 'kept', occurredAt: new Date(now - 20 * DAY).toISOString() }], now).length, fills.length + 1);
  assert.equal(normalize.mergeTrades(fills, [...fills, { ...fills[0], id: 'expired', occurredAt: new Date(now - 11 * 365 * DAY).toISOString() }], now).length, fills.length);
  assert.doesNotMatch(JSON.stringify(fills), /discard/);
  assert.deepEqual(normalize.normalizeHoldings(
    { balances: [{ token: 0, total: '1200.0' }, { token: 150, total: '2.0' }] },
    [{ assetPositions: [{ position: { coin: 'HYPE', szi: '-2', positionValue: '50' } }] }], spot,
  ), [
    { symbol: 'HYPE (perp)', tone: 'derivative', name: 'Hyperliquid futures' },
    { symbol: 'HYPE (spot)', tone: 'crypto', name: 'Hyperliquid' },
  ]);
  const after = Array.from({ length: 310 }, (_, index) => ({
    ...fills[3], id: `recent-${index}`, occurredAt: new Date(now - 9).toISOString(),
  }));
  const before = { ...fills[3], id: 'before-close', occurredAt: new Date(now - HOUR).toISOString() };
  const merged = normalize.mergeTrades([], [...after, before], now, new Date(now - 10).toISOString());
  assert.equal(merged.length, after.length + 1);
  assert.ok(merged.some((trade) => trade.id === before.id));
  const crowded = Array.from({ length: normalize.MAX_SAVED_TRADES + 5 }, (_, index) => ({
    ...fills[3], id: `crowd-${index}`, occurredAt: new Date(now - 9 - index).toISOString(),
  }));
  const capped = normalize.mergeTrades([], crowded, now, new Date(now - 10).toISOString());
  assert.ok(capped.length >= normalize.MAX_SAVED_TRADES);
  assert.ok(capped.some((trade) => trade.id === crowded.at(-1).id));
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

test('S3 scheduler completes the hourly vault and fund roster, repairs a partial write and suppresses duplicate provider runs', async () => {
  const s3 = memoryS3();
  const load = loader({
    '../awsS3': { getServerS3: () => s3.io, isMissingS3Object: (err) => err?.statusCode === 404 },
    '../s3Bucket': { s3BucketNameOrThrow: () => 'no-real-bucket' },
  });
  const api = load('../publicPortfolios');
  const { roster: sources, retiredRoster } = load('./roster');
  const roster = api.listPublicPortfolioAgents();
  const stable = roster[0].handle;
  const everyone = [...sources, ...retiredRoster].map(({ profile }) => profile);
  assert.equal(roster.length, 700);
  assert.equal(retiredRoster.length, 0);
  assert.deepEqual(['vault', 'fund'].map((kind) => sources.filter((source) => source.kind === kind).length), [100, 600]);
  assert.equal(new Set(everyone.map((p) => p.sourceUrl)).size, 700);
  assert.equal(new Set(everyone.map((p) => p.handle)).size, 700);
  assert.ok(everyone.every((p) => p.handle.startsWith('market-') && (!p.avatarUrl || /^\/api\/public-portfolio-avatar\?id=[a-z0-9-]+(?:&v=[a-z0-9]+)?$/.test(p.avatarUrl))));
  assert.equal(api.getPublicPortfolioAgentByHandle(stable.toUpperCase()), roster[0]);
  assert.ok(roster.some((agent) => agent.handle === 'market-kite-9'));
  assert.equal(api.getPublicPortfolioAgentByHandle('missing'), null);
  const fund = sources.find((source) => source.kind === 'fund').profile.handle;
  const savedFetch = global.fetch;
  const savedClock = Date.now;
  const savedKey = process.env.STOCKFIT_API_KEY;
  process.env.STOCKFIT_API_KEY = 'test-only';
  const hourStart = Date.parse('2026-12-09T12:00:00Z');
  let clock = hourStart;
  let upstreamFailure = false;
  let portfolioRequests = 0;
  let priceRequests = 0;
  Date.now = () => clock;
  global.fetch = async (url, opts) => {
    const href = String(url);
    if (href.startsWith('https://api.stockfit.io/')) assert.equal(opts.headers.Authorization, 'Bearer test-only');
    if (href.startsWith('https://api.stockfit.io/v1/api/price/history?')) {
      priceRequests++;
      const query = new URL(href).searchParams;
      assert.deepEqual([query.get('resolution'), query.get('adjusted')], ['1d', 'false']);
      return Response.json({ ...bars(['2026-12-04', 100], ['2026-12-07', 102], ['2026-12-08', 103.02]), symbol: query.get('symbol') });
    }
    if (href.startsWith('https://api.stockfit.io/v1/api/fund/holdings/daily?')) {
      return Response.json({ totalResults: 1, reportDate: '2026-12-08', data: [
        { ticker: 'MSFT US', title: 'Equity', name: 'MICROSOFT CORP', pctVal: 5.29, balance: 100, units: 'NS' },
      ] });
    }
    if (href.startsWith('https://api.stockfit.io/v1/api/fund/profile?')) {
      return Response.json([{ reportDate: '2026-09-30', netAssets: 50_000_000 }]);
    }
    if (href.startsWith('https://arkfunds.io/api/v2/etf/holdings?symbol=')) {
      return Response.json({ date_to: '2026-12-08', holdings: [{ date: '2026-12-08', ticker: 'TSLA', shares: 10, weight: 11.5 }] });
    }
    if (href.startsWith('https://arkfunds.io/api/v2/etf/trades?symbol=')) {
      return Response.json({ trades: [{ date: '2026-12-08', ticker: 'TSLA', direction: 'Buy', shares: 5 }] });
    }
    assert.equal(href, 'https://api.hyperliquid.xyz/info');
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
      case 'userFillsByTime': response = []; break;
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
    let sawFundsDone = false;
    // Stay inside the same UTC hour: 4 Hyperliquid + 16 StockFit ETFs per tick finish all 700 in 38 ticks (~44 min at 70s/tick).
    for (let i = 0; i < 45; i++) {
      clock += 70_000;
      const status = (await api.syncPublicPortfolioSnapshots()).status;
      if (!sawFundsDone && priceRequests === 600) {
        sawFundsDone = true;
      }
      if (status === 'complete') break;
      assert.equal(status, 'synced');
    }
    clock += 70_000;
    assert.equal((await api.syncPublicPortfolioSnapshots()).status, 'complete');
    assert.ok(sawFundsDone, 'all funds refresh before the hour completes');
    assert.equal(portfolioRequests, 100);
    assert.equal(priceRequests, 600);
    assert.equal([...s3.entries.keys()].filter((key) => key.includes('/hourly/')).length, 700);
    assert.equal((await api.readPublicPortfolioSnapshot('market-kite-9')).pnlUsd['24hr'], 1);
    const snapshot = await api.readPublicPortfolioSnapshot(stable);
    assert.equal(snapshot.pnlUsd['24hr'], 1);
    assert.equal(snapshot.trades.length, 1);
    assert.equal(snapshot.observedAt, new Date(hourStart).toISOString());
    const etf = await api.readPublicPortfolioSnapshot(fund);
    assert.ok(Math.abs(etf.pnlPercent['24hr'] - 1) < 1e-9);
    assert.equal(etf.discussionDay, '2026-12-08');
    assert.ok(Math.abs(etf.discussionPerformance.changePercent - 1) < 1e-9);
    assert.ok(Math.abs(etf.pnlUsd['24hr'] - 50_000_000 * (0.01 / 1.01)) < 1e-6, 'AUM × r / (1 + r) fills fund dollar ranges');
    assert.ok(etf.pnlUsd['1wk'] != null && etf.pnlUsd['1wk'] !== 0);
    assert.deepEqual(etf.holdings, [{ symbol: 'MSFT', tone: 'stock', name: 'Microsoft' }]);
    assert.equal(etf.holdingsUnavailable, undefined);
    assert.deepEqual(etf.trades, []);
    clock += HOUR;
    upstreamFailure = true;
    assert.equal((await api.syncPublicPortfolioSnapshots()).status, 'partial');
    assert.deepEqual(await api.readPublicPortfolioSnapshot(stable), snapshot);
    clock += 12 * HOUR;
    assert.equal(await api.readPublicPortfolioSnapshot(stable), null);
  } finally {
    Date.now = savedClock;
    global.fetch = savedFetch;
    if (savedKey === undefined) delete process.env.STOCKFIT_API_KEY;
    else process.env.STOCKFIT_API_KEY = savedKey;
  }
});

test('incomplete hourly sync pass carries remaining accounts across UTC hour boundaries instead of starving tail accounts', async () => {
  const s3 = memoryS3();
  const store = loader({
    '../awsS3': { getServerS3: () => s3.io, isMissingS3Object: (err) => err?.statusCode === 404 },
    '../s3Bucket': { s3BucketNameOrThrow: () => 'no-real-bucket' },
  })('./store');
  const targets = [
    ...Array.from({ length: 6 }, (_, i) => ({ handle: `v-${i}`, kind: 'vault' })),
    ...Array.from({ length: 26 }, (_, i) => ({ handle: `f-${i}`, kind: 'fund' })),
  ];
  const savedClock = Date.now;
  let clock = Date.parse('2026-12-09T11:58:00.000Z');
  Date.now = () => clock;
  try {
    const first = await store.acquireSync(targets);
    assert.equal(first.status, 'claimed');
    assert.deepEqual(first.handles, [
      'v-0', 'v-1', 'v-2', 'v-3',
      ...Array.from({ length: 24 }, (_, i) => `f-${i}`),
    ]);
    await store.finishSync(first, first.handles);

    // Advance across the UTC hour boundary before the pass finishes.
    clock = Date.parse('2026-12-09T12:02:00.000Z');
    const second = await store.acquireSync(targets);
    assert.equal(second.status, 'claimed');
    assert.deepEqual(second.handles, ['v-4', 'v-5', 'f-24', 'f-25'], 'tail accounts finish before restarting the roster');
    await store.finishSync(second, second.handles);

    clock += 4 * 60_000;
    const done = await store.acquireSync(targets);
    assert.equal(done.status, 'complete');
  } finally {
    Date.now = savedClock;
  }
});

test('incomplete pass resets retry-exhausted accounts on the next hour and starts fresh after 6h so early accounts never go stale', async () => {
  const s3 = memoryS3();
  const store = loader({
    '../awsS3': { getServerS3: () => s3.io, isMissingS3Object: (err) => err?.statusCode === 404 },
    '../s3Bucket': { s3BucketNameOrThrow: () => 'no-real-bucket' },
  })('./store');
  const targets = [
    { handle: 'f-ok', kind: 'fund' },
    { handle: 'f-flaky', kind: 'fund' },
  ];
  const savedClock = Date.now;
  let clock = Date.parse('2026-12-09T11:05:00.000Z');
  Date.now = () => clock;
  try {
    // First attempt succeeds for f-ok and fails for f-flaky; two more attempts exhaust f-flaky for hour 11.
    for (let attempt = 0; attempt < 3; attempt++) {
      const claim = await store.acquireSync(targets);
      assert.equal(claim.status, 'claimed');
      await store.finishSync(claim, attempt === 0 ? ['f-ok'] : []);
      clock += 20_000;
    }
    assert.equal((await store.acquireSync(targets)).status, 'retry-exhausted');

    // On hour 12, f-flaky gets fresh attempts while f-ok stays done.
    clock = Date.parse('2026-12-09T12:05:00.000Z');
    const nextHour = await store.acquireSync(targets);
    assert.equal(nextHour.status, 'claimed');
    assert.deepEqual(nextHour.handles, ['f-flaky']);
    await store.finishSync(nextHour, []);

    // Once the pass exceeds 6 hours, a brand-new pass starts so f-ok refreshes before going stale.
    clock = Date.parse('2026-12-09T18:05:00.000Z');
    const freshPass = await store.acquireSync(targets);
    assert.equal(freshPass.status, 'claimed');
    assert.deepEqual(freshPass.handles, ['f-ok', 'f-flaky']);
  } finally {
    Date.now = savedClock;
  }
});

test('sync status counts agents whose last successful sync is fresh from control.json alone and keeps that record across claims', async () => {
  const s3 = memoryS3();
  const store = loader({
    '../awsS3': { getServerS3: () => s3.io, isMissingS3Object: (err) => err?.statusCode === 404 },
    '../s3Bucket': { s3BucketNameOrThrow: () => 'no-real-bucket' },
  })('./store');
  const targets = [
    { handle: 'a', kind: 'fund' },
    { handle: 'b', kind: 'fund' },
  ];
  const roster = ['a', 'b', 'c'];
  const TWELVE_HOURS = 12 * 60 * 60 * 1000;
  const savedClock = Date.now;
  let clock = Date.parse('2026-12-09T11:05:00.000Z');
  Date.now = () => clock;
  try {
    const first = await store.acquireSync(targets);
    assert.equal(first.status, 'claimed');
    await store.finishSync(first, ['a']);
    clock += 20_000;
    const second = await store.acquireSync(targets);
    assert.equal(second.status, 'claimed');
    await store.finishSync(second, ['b']);

    const status = await store.readSyncStatus(roster, TWELVE_HOURS);
    assert.equal(status.freshInS3, 2);
    assert.equal(status.done, 2);
    assert.equal(status.remaining, 1);

    // A new claim must not wipe the per-agent freshness record.
    clock += 20_000;
    const third = await store.acquireSync(targets);
    assert.equal(third.status, 'complete');
    assert.equal((await store.readSyncStatus(roster, TWELVE_HOURS)).freshInS3, 2);

    // Records older than the freshness window stop counting.
    clock += TWELVE_HOURS + 60_000;
    assert.equal((await store.readSyncStatus(roster, TWELVE_HOURS)).freshInS3, 0);
  } finally {
    Date.now = savedClock;
  }
});

test('StockFit fund sync backfills verified historical buys across daily and quarterly N-PORT reportDates and filters cash sweep tickers', async () => {
  const fundSource = loader()('./fundSource');
  const savedFetch = global.fetch;
  const savedKey = process.env.STOCKFIT_API_KEY;
  process.env.STOCKFIT_API_KEY = 'test-key';
  const calls = [];
  const priceBars = [
    [Date.parse('2026-12-07T21:00:00Z'), 100],
    [Date.parse('2026-12-08T21:00:00Z'), 102],
  ];
  const steady = [
    { ticker: 'NVDA', name: 'NVIDIA CORP', pctVal: 18, balance: 1_000, units: 'NS' },
    { ticker: 'TSM', name: 'TAIWAN SEMI', pctVal: 12, balance: 900, units: 'NS' },
    { ticker: 'ASML', name: 'ASML HOLDING', pctVal: 10, balance: 800, units: 'NS' },
    { ticker: 'QCOM', name: 'QUALCOMM INC', pctVal: 8, balance: 700, units: 'NS' },
    { ticker: 'TXN', name: 'TEXAS INSTRUMENTS', pctVal: 7, balance: 650, units: 'NS' },
    { ticker: 'MU', name: 'MICRON TECH', pctVal: 6, balance: 600, units: 'NS' },
  ];
  global.fetch = async (url) => {
    const parsed = new URL(String(url));
    const reportDate = parsed.searchParams.get('reportDate');
    calls.push(`${parsed.pathname}:${reportDate ?? 'latest'}`);
    if (parsed.pathname.endsWith('/api/price/history')) return Response.json({ data: priceBars });
    if (parsed.pathname.endsWith('/api/fund/profile')) return Response.json({ netAssets: 500_000_000 });
    if (parsed.pathname.endsWith('/api/fund/holdings/daily') && !reportDate) {
      return Response.json({
        reportDate: '2026-12-08',
        data: [
          ...steady,
          { ticker: 'AMD', name: 'AMD INC', pctVal: 12, balance: 600, units: 'NS' },
          { ticker: 'AVGO', name: 'BROADCOM INC', pctVal: 10, balance: 500, units: 'NS' },
          { ticker: 'INTC', name: 'INTEL CORP', pctVal: 8, balance: 400, units: 'NS' },
          { ticker: 'FGXXX', name: 'FIRST AMERICAN GOVT OBLIG', pctVal: 2, balance: 999, units: 'NS' },
        ],
      });
    }
    if (parsed.pathname.endsWith('/api/fund/holdings/daily') && reportDate) {
      // Simulate daily history showing identical positions (no buy yet) so backfill steps into quarterly N-PORT.
      return Response.json({
        reportDate,
        data: [
          ...steady,
          { ticker: 'AMD', name: 'AMD INC', pctVal: 12, balance: 600, units: 'NS' },
          { ticker: 'AVGO', name: 'BROADCOM INC', pctVal: 10, balance: 500, units: 'NS' },
          { ticker: 'INTC', name: 'INTEL CORP', pctVal: 8, balance: 400, units: 'NS' },
        ],
      });
    }
    if (parsed.pathname.endsWith('/api/fund/holdings') && reportDate) {
      // Earlier quarterly N-PORT filing had steady core holdings and fewer shares in AMD/AVGO/INTC -> 3 verified buys!
      return Response.json({
        reportDate,
        data: [
          ...steady,
          { ticker: 'AMD', name: 'AMD INC', pctVal: 6, balance: 300, units: 'NS' },
          { ticker: 'AVGO', name: 'BROADCOM INC', pctVal: 5, balance: 250, units: 'NS' },
          { ticker: 'INTC', name: 'INTEL CORP', pctVal: 3, balance: 150, units: 'NS' },
        ],
      });
    }
    return new Response(null, { status: 404 });
  };
  const savedNow = Date.now;
  Date.now = () => now;
  try {
    const first = await fundSource.fetchFundSnapshot('SMH', null, now + 15_000);
    assert.ok(!first.holdings.some((h) => h.symbol === 'FGXXX'), 'money-market sweep ticker is filtered out');
    const buys = first.trades.filter((t) => t.action === 'bought');
    assert.ok(buys.length >= 3, `expected >= 3 backfilled buys, got ${buys.length}`);
    assert.ok(calls.some((c) => c.startsWith('/v1/api/fund/holdings:')), 'quarterly N-PORT endpoint was queried');

    // Once verified buys are already saved in previous.trades, later syncs skip historical backfill.
    calls.length = 0;
    await fundSource.fetchFundSnapshot('SMH', first, now + 15_000);
    assert.ok(!calls.some((c) => c.includes(':202')), `expected no historical backfill calls, got ${JSON.stringify(calls)}`);
  } finally {
    Date.now = savedNow;
    global.fetch = savedFetch;
    if (savedKey === undefined) delete process.env.STOCKFIT_API_KEY;
    else process.env.STOCKFIT_API_KEY = savedKey;
  }
});

test('strict age-gated qualifyingReturnPercent enforces >= 3yr for Hyperliquid (>= $100 equity) and >= 6yr for ETFs', () => {
  const { readPortfolio } = loader()('./normalize');
  const { fundReturns, readFundCloses } = loader()('./fund');
  const YEAR = 365.25 * DAY;
  const weeklySeries = (spanMs, startEquity, endPnl) => {
    const start = now - spanMs;
    const steps = Math.ceil(spanMs / (14 * DAY));
    const accountValueHistory = [];
    const pnlHistory = [];
    for (let i = 0; i <= steps; i++) {
      const t = i === steps ? now : start + Math.round((spanMs * i) / steps);
      const frac = i / steps;
      accountValueHistory.push([t, String(startEquity + endPnl * frac)]);
      pnlHistory.push([t, String(endPnl * frac)]);
    }
    return { accountValueHistory, pnlHistory };
  };

  // Hyperliquid >= 3.2yr with $1,000 funded equity -> qualifies with strict 3yr total %.
  const veteran = readPortfolio([
    ['day', curve(now - DAY, now, 2000, 10)],
    ['allTime', weeklySeries(3.2 * YEAR, 1000, 1500)],
  ], now);
  assert.ok(veteran.historyYears >= 3.19);
  assert.ok(typeof veteran.qualifyingReturnPercent === 'number' && veteran.qualifyingReturnPercent > 100);

  // Hyperliquid < 3yr (2.5yr) -> disqualified (qualifyingReturnPercent === null).
  const rookie = readPortfolio([
    ['day', curve(now - DAY, now, 2000, 10)],
    ['allTime', weeklySeries(2.5 * YEAR, 1000, 5000)],
  ], now);
  assert.ok(rookie.historyYears < 3);
  assert.equal(rookie.qualifyingReturnPercent, null);

  // Hyperliquid >= 3.2yr but sub-$100 dust at 3yr mark -> disqualified (no quadrillion-% distortion).
  const dustSeries = (() => {
    const spanMs = 3.2 * YEAR;
    const start = now - spanMs;
    const steps = Math.ceil(spanMs / (14 * DAY));
    const accountValueHistory = [];
    const pnlHistory = [];
    for (let i = 0; i <= steps; i++) {
      const t = i === steps ? now : start + Math.round((spanMs * i) / steps);
      const funded = t > now - YEAR ? 5000 : 0.5;
      accountValueHistory.push([t, String(funded)]);
      pnlHistory.push([t, String(t > now - YEAR ? 4000 : 0)]);
    }
    return { accountValueHistory, pnlHistory };
  })();
  const dust = readPortfolio([
    ['day', curve(now - DAY, now, 5000, 10)],
    ['allTime', dustSeries],
  ], now);
  assert.equal(dust.qualifyingReturnPercent, null);

  // ETF >= 6yr -> qualifies with strict 6yr total % return.
  const oldEtf = fundReturns(readFundCloses(bars(['2020-12-07', 100], ['2026-12-07', 250], ['2026-12-08', 260]), now), now);
  assert.ok(oldEtf.historyYears >= 6);
  assert.ok(Math.abs(oldEtf.qualifyingReturnPercent - 160) < 1e-6);

  // ETF < 6yr (e.g. 2024 spot BTC ETF) -> disqualified (qualifyingReturnPercent === null).
  const youngEtf = fundReturns(readFundCloses(bars(['2024-01-11', 100], ['2026-12-07', 180], ['2026-12-08', 190]), now), now);
  assert.ok(youngEtf.historyYears < 6);
  assert.equal(youngEtf.qualifyingReturnPercent, null);
});
