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
  members = { checked: 0, withConnection: 0, due: 0, synced: 0, failed: 0, stoppedForTime: false },
  membersError = null,
  sync = { status: 'synced', succeeded: ['market-kite-9'], failed: [] },
  publication = { status: 'published', postsPublished: 1, providerCalls: 1 },
  needsModel = false,
  openaiKey = 'test-token',
  stockFitKey = 'stockfit-token',
} = {}) {
  const calls = [];
  const env = { OPENAI_API_KEY: openaiKey, STOCKFIT_API_KEY: stockFitKey };
  const deps = {
    '../../src/lib/server/agentFeedText': {
      publicFeedConversationStyle: () => 'spoken',
      getGrokFeedTextProvider(key, purpose) {
        calls.push(['provider', key ?? null, purpose, env.OPENAI_API_KEY]);
        if (!env.OPENAI_API_KEY?.trim()) return null;
        return { async generate() { calls.push('model'); return {}; } };
      },
    },
    '../../src/lib/server/memberInvestmentSync': {
      async syncMemberInvestmentSnapshots() {
        calls.push('members');
        if (membersError) throw membersError;
        return members;
      },
    },
    '../../src/lib/server/publicPortfolios': {
      async syncPublicPortfolioSnapshots() { calls.push('sync'); return sync; },
    },
    '../../src/lib/server/publicPortfolioFeed': {
      async generatePublicPortfolioFeed(provider) {
        assert.equal(provider.conversationStyle, 'spoken');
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

test('scheduled ticks sync members first, then public snapshots, and do not call Grok when publishing is not due', async () => {
  const { calls, handler } = worker({ publication: { status: 'already-ran', postsPublished: 0, providerCalls: 0 } });
  const result = await handler();
  assert.deepEqual(calls, ['members', 'sync', 'publish']);
  assert.equal(result.publication.status, 'already-ran');
});

test('a failing member sync does not block the public publication', async () => {
  const { calls, handler } = worker({ membersError: new Error('SnapTrade unavailable') });
  await handler();
  assert.deepEqual(calls, ['members', 'sync', 'publish']);
});

test('connected members are authors in the one public publication per tick', async () => {
  const { calls, handler } = worker({ publication: { status: 'no-new-posts', postsPublished: 0, providerCalls: 0 } });
  await handler();
  assert.deepEqual(calls, ['members', 'sync', 'publish']);
});

test('a due publication reads Grok from the environment when the model is needed', async () => {
  const { calls, handler } = worker({ needsModel: true });
  await handler();
  assert.deepEqual(calls, [
    'members', 'sync', 'publish', ['provider', null, 'public-feed', 'test-token'], 'model',
  ]);
});

test('a failed publication or a fully failed sync fails the invocation for Lambda retries', async () => {
  const failedPublication = worker({ publication: { status: 'generation-unavailable' } });
  await assert.rejects(failedPublication.handler(), /No valid OpenAI discussion/);
  const failedSync = worker({ sync: { status: 'partial', succeeded: [], failed: ['market-kite-9'] } });
  await assert.rejects(failedSync.handler(), /No public portfolio snapshots/);
  assert.deepEqual(failedSync.calls, ['members', 'sync', 'publish']);
});

test('missing StockFit key fails before any sync', async () => {
  const { calls, handler } = worker({ stockFitKey: '' });
  await assert.rejects(handler(), /STOCKFIT_API_KEY/);
  assert.deepEqual(calls, []);
});

test('missing OpenAI key fails only when generation is attempted', async () => {
  const { calls, handler } = worker({ needsModel: true, openaiKey: '' });
  await assert.rejects(handler(), /OPENAI_API_KEY/);
  assert.deepEqual(calls, ['members', 'sync', 'publish', ['provider', null, 'public-feed', '']]);
});
