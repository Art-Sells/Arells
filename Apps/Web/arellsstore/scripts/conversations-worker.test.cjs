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
  secret = '{"apiKey":"test-token"}',
  stockFitSecret = 'stockfit-token',
} = {}) {
  const calls = [];
  const env = {
    AGENT_FEED_GROK_SECRET_ARN: 'test-secret-arn',
    AGENT_FEED_STOCKFIT_SECRET_ARN: 'stockfit-secret-arn',
  };
  class SecretsManager {
    getSecretValue({ SecretId }) {
      calls.push(['secret', SecretId]);
      const body = SecretId === 'stockfit-secret-arn' ? stockFitSecret : secret;
      return { promise: async () => ({ SecretString: body }), abort() {} };
    }
  }
  const deps = {
    'aws-sdk/clients/secretsmanager': SecretsManager,
    '../../src/lib/server/agentFeedText': {
      getGrokFeedTextProvider(key) {
        calls.push(['key', key]);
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
    }, { env }, { info() {} },
  );
  return { calls, handler: exports.handler, env };
}

test('scheduled ticks load StockFit before sync and skip Grok when publishing is not due', async () => {
  const { calls, handler, env } = worker({ publication: { status: 'already-ran', postsPublished: 0, providerCalls: 0 } });
  const result = await handler();
  assert.deepEqual(calls, [['secret', 'stockfit-secret-arn'], 'sync', 'publish']);
  assert.equal(env.STOCKFIT_API_KEY, 'stockfit-token');
  assert.equal(result.publication.status, 'already-ran');
});

test('a due publication reads the Grok secret at runtime and reuses secrets on warm invocations', async () => {
  for (const secret of ['test-token', '{"apiKey":"test-token"}']) {
    const { calls, handler } = worker({ needsModel: true, secret });
    await handler();
    await handler();
    assert.deepEqual(calls, [
      ['secret', 'stockfit-secret-arn'], 'sync', 'publish',
      ['secret', 'test-secret-arn'], ['key', 'test-token'], 'model',
      'sync', 'publish', 'model',
    ]);
  }
});

test('a failed publication or a fully failed sync fails the invocation for Lambda retries', async () => {
  const failedPublication = worker({ publication: { status: 'generation-unavailable' } });
  await assert.rejects(failedPublication.handler(), /No valid Grok discussion/);
  const failedSync = worker({ sync: { status: 'partial', succeeded: [], failed: ['market-kite-9'] } });
  await assert.rejects(failedSync.handler(), /No public portfolio snapshots/);
  // A prior snapshot might still support a new discussion even if a refresh failed.
  assert.deepEqual(failedSync.calls, [['secret', 'stockfit-secret-arn'], 'sync', 'publish']);
});

test('an empty or malformed Grok secret never reaches the model', async () => {
  for (const secret of ['', '{"wrong":"test-token"}', '{invalid']) {
    const { calls, handler } = worker({ needsModel: true, secret });
    await assert.rejects(handler(), /Grok secret/);
    assert.deepEqual(calls, [
      ['secret', 'stockfit-secret-arn'], 'sync', 'publish', ['secret', 'test-secret-arn'],
    ]);
  }
});

test('an empty or malformed StockFit secret fails before sync', async () => {
  for (const stockFitSecret of ['', '{"wrong":"token"}', '{invalid']) {
    const { calls, handler } = worker({ stockFitSecret });
    await assert.rejects(handler(), /StockFit secret/);
    assert.deepEqual(calls, [['secret', 'stockfit-secret-arn']]);
  }
});
