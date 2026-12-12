const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');
const ts = require('typescript');

const source = fs.readFileSync(path.join(__dirname, '../src/lib/server/investments/portfolioPerformance.ts'), 'utf8');
const exportsObject = {};
vm.runInNewContext(ts.transpileModule(source, {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 },
}).outputText, {
  exports: exportsObject,
});
const { getVerifiedPortfolioPerformance } = exportsObject;

const dayOne = '2026-12-01T22:00:00.000Z';
const dayTwo = '2026-12-02T22:00:00.000Z';
const dayThree = '2026-12-03T22:00:00.000Z';
const account = (amount, transactionsThrough = '2026-12-02') => ({ id: 'real-account', currency: 'USD', amount, transactionsThrough });
const position = (symbol, marketValue) => ({ symbol, marketValue, assetClass: 'stock', currency: 'USD' });
const observation = (observedAt, amount, positions) => ({ observedAt, accounts: [account(amount)], positions });

const one = observation(dayOne, 1000, [position('NVDA', 500), position('MSFT', 400)]);
const two = observation(dayTwo, 950, [position('NVDA', 455), position('MSFT', 395)]);
const three = observation(dayThree, 1200, [position('NVDA', 700), position('MSFT', 400)]);

test('portfolio change uses the latest fully-synced pair and reconciles the largest position move', () => {
  const performance = getVerifiedPortfolioPerformance([three, one, two], [account(1200)], []);
  assert.equal(performance.confirmed, true);
  assert.equal(performance.changePercent, -5);
  assert.equal(performance.periodStart, dayOne);
  assert.equal(performance.periodEnd, dayTwo);
  assert.equal(performance.topContributorSymbol, 'NVDA');
});

test('never treats deposits, withdrawals, or unclassified activity as gains and losses', () => {
  for (const type of ['DEPOSIT', 'WITHDRAWAL', 'OTHER']) {
    const result = getVerifiedPortfolioPerformance([one, two], [account(950)], [{ id: 'cash-change', type, symbol: null, time: '2026-12-02T00:00:00.000Z' }]);
    assert.equal(result, undefined);
  }
});

test('a trade prevents unsupported position attribution but still allows total performance', () => {
  const performance = getVerifiedPortfolioPerformance([one, two], [account(950)], [{ id: 'real-fill', type: 'SELL', symbol: 'NVDA', time: dayTwo }]);
  assert.equal(performance.changePercent, -5);
  assert.equal(performance.topContributorSymbol, undefined);
});

test('an unsynced or incomparable account cannot be silently omitted from the return', () => {
  assert.equal(getVerifiedPortfolioPerformance([one, two], [account(950, '2026-12-01')], []), undefined);
  assert.equal(getVerifiedPortfolioPerformance([one, two], [account(950), { ...account(10), id: 'new-account' }], []), undefined);
  assert.equal(getVerifiedPortfolioPerformance([one, two], [account(950), { ...account(10), id: 'new-account', currency: 'CAD' }], []), undefined);
});
