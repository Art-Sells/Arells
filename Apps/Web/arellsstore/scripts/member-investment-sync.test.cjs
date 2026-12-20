const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');
const ts = require('typescript');

function load(file, dependencies) {
  const filename = path.resolve(__dirname, '../src', file);
  const { outputText } = ts.transpileModule(fs.readFileSync(filename, 'utf8'), {
    fileName: filename,
    compilerOptions: { target: ts.ScriptTarget.ES2020, module: ts.ModuleKind.CommonJS, esModuleInterop: true },
  });
  const exports = {};
  new vm.Script(outputText, { filename }).runInNewContext({
    exports, require: (id) => {
      assert.ok(dependencies[id], `Unexpected dependency ${id}`);
      return dependencies[id];
    },
  });
  return exports;
}

const minutesAgo = (minutes) => new Date(Date.now() - minutes * 60_000).toISOString();

test('a snapshot is due for refresh once it is about 15 minutes old, allowing for scheduler lag', () => {
  const { refreshIsDue } = load('lib/server/investments/refreshInterval.ts', {});
  assert.equal(refreshIsDue(undefined), true);
  assert.equal(refreshIsDue('not a date'), true);
  assert.equal(refreshIsDue(minutesAgo(5)), false);
  assert.equal(refreshIsDue(minutesAgo(10)), false);
  assert.equal(refreshIsDue(minutesAgo(15)), true);
  assert.equal(refreshIsDue(minutesAgo(14.5)), true);
});

function job({ profiles, snapshots, syncError = null }) {
  const calls = [];
  const deps = {
    './agentProfiles': {
      async listAllAgentProfiles() { return profiles; },
      async shareSyncedHoldingsByDefault(email) { calls.push(['share', email]); },
    },
    './investments': {
      async readInvestmentConnectionStatus(email) {
        const connected = email !== 'signed-out@example.com';
        return { connections: connected ? [{ status: 'connected' }] : [] };
      },
      async readInvestmentSnapshot(email) { return snapshots[email] ?? null; },
      async syncInvestmentSnapshot(email, options) {
        calls.push(['sync', email, options]);
        if (syncError) throw syncError;
      },
    },
    './investments/refreshInterval': load('lib/server/investments/refreshInterval.ts', {}),
  };
  const { syncMemberInvestmentSnapshots } = load('lib/server/memberInvestmentSync.ts', deps);
  return { calls, run: (options = { maxWorkMs: 30_000 }) => syncMemberInvestmentSnapshots(options) };
}

test('only connected members whose snapshot is due are refreshed and then re-shared', async () => {
  const { calls, run } = job({
    profiles: [
      { email: 'fresh@example.com' },
      { email: 'due@example.com' },
      { email: 'signed-out@example.com' },
    ],
    snapshots: {
      'fresh@example.com': { updatedAt: minutesAgo(3) },
      'due@example.com': { updatedAt: minutesAgo(20) },
    },
  });
  const result = JSON.parse(JSON.stringify(await run()));
  assert.deepEqual(JSON.parse(JSON.stringify(calls)), [
    ['sync', 'due@example.com', { refresh: true }],
    ['share', 'due@example.com'],
  ]);
  assert.deepEqual(result, {
    checked: 3, withConnection: 2, due: 1, synced: 1, failed: 0, stoppedForTime: false,
  });
});

test('a failing member is counted and does not stop the remaining members', async () => {
  const { calls, run } = job({
    profiles: [{ email: 'a@example.com' }, { email: 'b@example.com' }],
    snapshots: {},
    syncError: new Error('SnapTrade 429'),
  });
  const result = await run();
  assert.equal(calls.filter(([kind]) => kind === 'sync').length, 2);
  assert.equal(result.failed, 2);
  assert.equal(result.synced, 0);
});

test('the job stops once its time budget is spent', async () => {
  const { calls, run } = job({ profiles: [{ email: 'a@example.com' }], snapshots: {} });
  const result = JSON.parse(JSON.stringify(await run({ maxWorkMs: -1 })));
  assert.deepEqual(calls, []);
  assert.equal(result.stoppedForTime, true);
});
