const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const ts = require('typescript');

const filename = path.resolve(__dirname, '../workers/conversations/handler.ts');
const { outputText } = ts.transpileModule(fs.readFileSync(filename, 'utf8'), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true },
  fileName: filename,
});

function worker({
  sync = { status: 'synced', succeeded: ['market-kite-9'], failed: [] },
  publication = { status: 'published', postsPublished: 1, providerCalls: 1 },
  needsModel = false,
  grokKey = 'test-token',
  stockFitKey = 'stockfit-token',
} = {}) {
  const calls = [];
  const env = { GROK_API_KEY: grokKey, STOCKFIT_API_KEY: stockFitKey };
  const deps = {
    '../../src/lib/server/agentFeedText': {
      getGrokFeedTextProvider(key, purpose) {
        calls.push(['provider', key ?? null, purpose, env.GROK_API_KEY]);
        if (!env.GROK_API_KEY?.trim()) return null;
        return { async generate() { calls.push('model'); return {}; } };
      },
    },
    '../../src/lib/server/publicPortfolios': {
      async syncPublicPortfolioSnapshots() { calls.push('sync'); return sync; },
    },
    '../../src/lib/server/publicPortfolioFeed': {
      async generatePublicPortfolioFeed(provider) {
        calls.push('publish');
        if (needsModel) await provider.generate({}, new AbortController().signal);
        return publication;
      },
    },
  };
  const exports = {};
  new Function('exports', 'require', 'process', 'console', outputText)(
    exports, (id) => {
      assert.ok(deps[id], `Unexpected dependency ${id}`);
      return deps[id];
    }, { env }, { info() {}, error() {} },
  );
  return { calls, handler: exports.handler };
}

test('scheduled ticks sync first and do not call Grok when publishing is not due', async () => {
  const { calls, handler } = worker({ publication: { status: 'already-ran', postsPublished: 0, providerCalls: 0 } });
  const result = await handler();
  assert.deepEqual(calls, ['sync', 'publish']);
  assert.equal(result.publication.status, 'already-ran');
});

test('connected members are authors in the one public publication per tick', async () => {
  const { calls, handler } = worker({ publication: { status: 'no-new-posts', postsPublished: 0, providerCalls: 0 } });
  await handler();
  assert.deepEqual(calls, ['sync', 'publish']);
});

test('a due publication reads Grok from the environment when the model is needed', async () => {
  const { calls, handler } = worker({ needsModel: true });
  await handler();
  assert.deepEqual(calls, [
    'sync', 'publish', ['provider', null, 'public-feed', 'test-token'], 'model',
  ]);
});

test('a failed publication or a fully failed sync fails the invocation for Lambda retries', async () => {
  const failedPublication = worker({ publication: { status: 'generation-unavailable' } });
  await assert.rejects(failedPublication.handler(), /No valid Grok discussion/);
  const failedSync = worker({ sync: { status: 'partial', succeeded: [], failed: ['market-kite-9'] } });
  await assert.rejects(failedSync.handler(), /No public portfolio snapshots/);
  assert.deepEqual(failedSync.calls, ['sync', 'publish']);
});

test('missing StockFit key fails before sync', async () => {
  const { calls, handler } = worker({ stockFitKey: '' });
  await assert.rejects(handler(), /STOCKFIT_API_KEY/);
  assert.deepEqual(calls, []);
});

test('missing Grok key fails only when generation is attempted', async () => {
  const { calls, handler } = worker({ needsModel: true, grokKey: '' });
  await assert.rejects(handler(), /GROK_API_KEY/);
  assert.deepEqual(calls, ['sync', 'publish', ['provider', null, 'public-feed', '']]);
});
