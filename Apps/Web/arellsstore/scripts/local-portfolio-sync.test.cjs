const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { setImmediate: flush } = require('node:timers/promises');
const { test } = require('node:test');
const { runInNewContext } = require('node:vm');

const filename = require.resolve('./prime-local-portfolio-feed.cjs');
const source = readFileSync(filename, 'utf8');
const FEED_MS = 5_000;
const SYNC_MS = 30_000;

function run({
  missingKey = false,
  failFirstSync = false,
  publicationStatuses = [],
  generationMs = 0,
  syncMs = 0,
  env = {},
  extraArgs = [],
} = {}) {
  const calls = [];
  const publishStarts = [];
  const pauses = [];
  let now = 0;
  const fakeProcess = { argv: ['node', filename, '--watch', ...extraArgs], env: { ...env }, chdir() {}, cwd: () => 'app' };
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
        if (failFirstSync && calls.filter((call) => call === 'sync').length === 1) {
          throw Object.assign(new Error(), { code: 'TimeoutError' });
        }
        if (syncMs) {
          await new Promise((resolve) => {
            pauses.push({
              ms: syncMs,
              kind: 'sync',
              resume: () => { now += syncMs; resolve(); },
            });
          });
        }
        return { status: 'synced' };
      },
    },
    '../src/lib/server/agentConversations': {
      async generateAgentFeed() { return { status: 'no-new-posts', postsPublished: 0, providerCalls: 0 }; },
    },
    '../src/lib/server/publicPortfolioFeed': {
      async generatePublicPortfolioFeed(actualProvider, options) {
        assert.equal(actualProvider, provider);
        assert.equal(options.intervalMs, FEED_MS);
        assert.equal(options.postSpacingMs, FEED_MS);
        assert.equal(options.singleUpdate, true);
        publishStarts.push(now);
        calls.push('publish');
        now += generationMs;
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
  return { calls, pauses, publishStarts, fakeProcess };
}

test('local watch syncs every 30 seconds and checks the feed every five seconds', async () => {
  const { calls, pauses, fakeProcess, publishStarts } = run();
  await flush();
  assert.equal(fakeProcess.env.NODE_ENV, 'development');
  assert.deepEqual(calls, ['sync', 'publish']);
  const ticks = SYNC_MS / FEED_MS;
  for (let tick = 0; tick < ticks; tick++) {
    assert.equal(pauses[tick].ms, FEED_MS);
    pauses[tick].resume();
    await flush();
  }
  assert.deepEqual(publishStarts, Array.from({ length: ticks + 1 }, (_, i) => i * FEED_MS));
  assert.deepEqual(calls.slice(-3), ['publish', 'sync', 'publish']);
  assert.equal(calls.filter((call) => call === 'sync').length, 2);
});

test('local watch keeps the five-second cadence after publication and generation failure', async () => {
  const { calls, pauses } = run({ publicationStatuses: ['published', 'generation-unavailable', 'no-new-posts', 'daily-cap'] });
  await flush();
  for (let tick = 0; tick < 4; tick++) {
    assert.equal(pauses[tick].ms, FEED_MS);
    pauses[tick].resume();
    await flush();
  }
  assert.deepEqual(calls, ['sync', 'publish', 'publish', 'publish', 'publish', 'publish']);
});

test('a slow run does not overlap another generation', async () => {
  const { publishStarts, pauses } = run({ generationMs: 16_000 });
  await flush();
  assert.equal(pauses[0].ms, 0);
  pauses[0].resume();
  await flush();
  assert.deepEqual(publishStarts, [0, 16_000]);
});

test('local watch keeps publishing while portfolio sync is still running', async () => {
  const { calls, pauses, publishStarts } = run({ syncMs: 45_000 });
  await flush();
  assert.equal(calls.filter((call) => call === 'sync').length, 1);
  assert.equal(calls.filter((call) => call === 'publish').length, 1);
  assert.equal(publishStarts[0], 0);
  // Feed delay is 5s even though sync is still in flight for 45s.
  const feedPause = pauses.find((pause) => pause.kind !== 'sync' && pause.ms === FEED_MS);
  assert.ok(feedPause);
  feedPause.resume();
  await flush();
  assert.equal(calls.filter((call) => call === 'publish').length, 2);
  assert.equal(publishStarts[1], FEED_MS);
});

test('local watch can publish from cached data after a sync failure and still syncs without a key', async () => {
  const retry = run({ failFirstSync: true });
  const noKey = run({ missingKey: true });
  await flush();
  // Sync is backgrounded, so the first publish can land before the sync error is reported.
  assert.equal(retry.calls.filter((call) => call === 'sync').length, 1);
  assert.equal(retry.calls.filter((call) => call === 'publish').length, 1);
  assert.ok(retry.calls.includes('TimeoutError'));
  assert.deepEqual(noKey.calls, ['sync', 'Configure a server-side Grok API key to publish discussions.']);
  retry.pauses[0].resume();
  await flush();
  assert.equal(retry.calls.filter((call) => call === 'publish').length, 2);
  assert.equal(noKey.pauses[0].ms, SYNC_MS);
});
