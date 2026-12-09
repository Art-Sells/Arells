const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { setImmediate: flush } = require('node:timers/promises');
const { test } = require('node:test');
const { runInNewContext } = require('node:vm');

const filename = require.resolve('./prime-local-portfolio-feed.cjs');
const source = readFileSync(filename, 'utf8');

function run({ missingKey = false, failFirstSync = false, publicationStatuses = [] } = {}) {
  const calls = [];
  const pauses = [];
  let now = 0;
  const fakeProcess = { argv: ['node', filename, '--watch'], env: {}, chdir() {}, cwd: () => 'app' };
  const provider = {};
  const modules = {
    'node:fs': {},
    'node:path': require('node:path'),
    'node:timers/promises': {
      setTimeout: (ms) => new Promise((resolve) => pauses.push({
        ms, resume: () => { now += ms; resolve(); },
      })),
    },
    '@next/env': { loadEnvConfig() {} },
    typescript: {},
    '../src/lib/server/agentFeedText': { getGrokFeedTextProvider: () => missingKey ? undefined : provider },
    '../src/lib/server/publicPortfolios': {
      async syncPublicPortfolioSnapshots() {
        calls.push('sync');
        if (failFirstSync && calls.length === 1) throw Object.assign(new Error(), { code: 'TimeoutError' });
        return { status: 'synced' };
      },
    },
    '../src/lib/server/publicPortfolioFeed': {
      async generatePublicPortfolioFeed(actualProvider) {
        assert.equal(actualProvider, provider);
        calls.push('publish');
        return { status: publicationStatuses.shift() ?? 'no-new-posts' };
      },
    },
  };
  runInNewContext(source, {
    __dirname,
    require: Object.assign((id) => modules[id], { extensions: {} }),
    Date: { now: () => now },
    process: fakeProcess,
    console: { log() {}, error: (_, message) => calls.push(message) },
  });
  return { calls, pauses, fakeProcess };
}

test('local watch syncs immediately, then syncs before each feed update', async () => {
  const { calls, pauses, fakeProcess } = run();
  await flush();
  assert.equal(fakeProcess.env.NODE_ENV, 'development');
  assert.deepEqual(calls, ['sync', 'publish']);
  assert.equal(pauses[0].ms, 300_000);
  pauses[0].resume();
  await flush();
  assert.deepEqual(calls, ['sync', 'publish', 'sync', 'publish']);
});

test('local watch publishes queued activity at thirty-second intervals without re-polling Hyperliquid', async () => {
  const { calls, pauses } = run({ publicationStatuses: ['published', 'published', 'no-new-posts'] });
  await flush();
  assert.equal(pauses[0].ms, 30_000);
  pauses[0].resume();
  await flush();
  assert.equal(pauses[1].ms, 30_000);
  pauses[1].resume();
  await flush();
  assert.deepEqual(calls, ['sync', 'publish', 'publish', 'publish']);
  assert.equal(pauses[2].ms, 240_000);
  pauses[2].resume();
  await flush();
  assert.deepEqual(calls, ['sync', 'publish', 'publish', 'publish', 'sync', 'publish']);
});

test('local watch retries transient sync failures and still syncs without a Grok key', async () => {
  const retry = run({ failFirstSync: true });
  const noKey = run({ missingKey: true });
  await flush();
  assert.deepEqual(retry.calls, ['sync', 'TimeoutError']);
  assert.deepEqual(noKey.calls, ['sync', 'Configure a server-side Grok API key to publish discussions.']);
  retry.pauses[0].resume();
  await flush();
  assert.deepEqual(retry.calls, ['sync', 'TimeoutError', 'sync', 'publish']);
});
