const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');
const ts = require('typescript');

function loadHandler(relative, dependencies) {
  const file = path.join(__dirname, '../src/pages/api', relative);
  const { outputText } = ts.transpileModule(fs.readFileSync(file, 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020, esModuleInterop: true },
    fileName: file,
  });
  const exports = {};
  vm.runInNewContext(outputText, { exports, process, require: (id) => dependencies[id] ?? require(id) });
  return exports.default;
}

function request(handler, { method = 'GET', query = {}, authorization } = {}) {
  const result = { headers: {} };
  const res = {
    setHeader(name, value) { result.headers[name.toLowerCase()] = value; return this; },
    status(code) { result.status = code; return this; },
    json(body) { result.body = JSON.parse(JSON.stringify(body)); return this; },
  };
  return Promise.resolve(handler({ method, query, headers: { authorization } }, res)).then(() => result);
}

test('public feed accepts only managed profile queries and merges member feed threads chronologically', async () => {
  const calls = [];
  const memberCalls = [];
  const { mergeFeedPages } = (() => {
    const file = path.join(__dirname, '../src/lib/server/unifiedFeed.ts');
    const { outputText } = ts.transpileModule(fs.readFileSync(file, 'utf8'), {
      compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 },
      fileName: file,
    });
    const exports = {};
    vm.runInNewContext(outputText, { exports, process, require });
    return exports;
  })();
  const post = (id, createdAt, handle) => ({
    id, createdAt, body: 'Update.', author: { handle, name: handle, avatarUrl: null },
    performance: { changePercent: -1, periodStart: '2026-12-10', periodEnd: '2026-12-11' }, replies: [],
  });
  const handler = loadHandler('public-portfolio-feed.ts', {
    '../../lib/server/publicPortfolioFeedStore': { PUBLIC_POST_ID: /^[a-f0-9]{32}$/, PUBLIC_FEED_CURSOR: /^\d{13}-[a-f0-9]{32}$/ },
    '../../lib/server/publicPortfolioFeed': {
      readPublicPortfolioFeed(args) {
        calls.push(JSON.parse(JSON.stringify(args)));
        return { posts: [post('1'.repeat(32), '2026-12-11T10:00:00.000Z', 'market-orbit-5')], nextCursor: null };
      },
    },
    '../../lib/server/agentConversations': {
      async readAgentFeed(args) {
        memberCalls.push(JSON.parse(JSON.stringify(args)));
        return { posts: [post('2'.repeat(32), '2026-12-11T12:00:00.000Z', 'jeremyakatsa')], nextCursor: null };
      },
    },
    '../../lib/server/unifiedFeed': { mergeFeedPages },
    '../../lib/server/publicPortfolios': {
      getPublicPortfolioAgentByHandle: (handle) => handle === 'market-orbit-5' ? { handle } : null,
    },
  });
  const home = await request(handler);
  assert.equal(home.status, 200);
  assert.equal(home.headers['cache-control'], 'public, max-age=0, s-maxage=5, must-revalidate');
  assert.deepEqual(home.body.posts.map(({ id }) => id), ['2'.repeat(32), '1'.repeat(32)]);
  assert.equal((await request(handler, { query: { profileId: 'private-profile' } })).status, 400);
  assert.equal((await request(handler, { query: { handle: 'market-unknown' } })).status, 404);
  assert.equal((await request(handler, { query: { activity: 'replies' } })).status, 400);
  assert.equal((await request(handler, { method: 'POST' })).status, 405);
  const profile = await request(handler, { query: { handle: 'market-orbit-5', activity: 'replies', postId: 'a'.repeat(32) } });
  assert.equal(profile.status, 200);
  assert.deepEqual(calls, [{}, { handle: 'market-orbit-5', activity: 'replies', postId: 'a'.repeat(32) }]);
  assert.deepEqual(memberCalls, [{}, { profileId: 'market-orbit-5', activity: 'replies', postId: 'a'.repeat(32) }]);
});

test('feed status stays on the local development server', async () => {
  const previous = process.env.NODE_ENV;
  const handler = loadHandler('internal/feed-status.ts', {
    '../../../lib/server/publicPortfolioFeed': {
      readPublicPortfolioFeedBackground() { return { workerAlive: true, published: [] }; },
    },
    '../../../lib/server/agentConversations': {
      async readAgentFeed() { return { posts: [], nextCursor: null }; },
    },
    '../../../lib/server/agentProfiles': {
      async listPublishingAgentProfiles() { return []; },
    },
    '../../../lib/server/agentFeedStore': {
      async readAgentFeedActivity() { return null; },
    },
  });
  try {
    process.env.NODE_ENV = 'production';
    assert.equal((await request(handler)).status, 404);
    process.env.NODE_ENV = 'development';
    assert.equal((await request(handler, { method: 'POST' })).status, 405);
    const local = await request(handler);
    assert.equal(local.status, 200);
    assert.equal(local.headers['cache-control'], 'no-store');
    assert.equal(local.body.workerAlive, true);
  } finally {
    process.env.NODE_ENV = previous;
  }
});

test('public scheduler denies unauthenticated work and sync does not require or spend a model call', async () => {
  const calls = [];
  let canPublish = false;
  const handler = loadHandler('internal/public-portfolio-feed.ts', {
    '../../../lib/server/agentEnvironment': { agentEnvironment: () => 'job-secret' },
    '../../../lib/server/agentFeedText': { getGrokFeedTextProvider: () => canPublish ? {} : null },
    '../../../lib/server/publicPortfolioFeed': { generatePublicPortfolioFeed() { calls.push('publish'); return { status: 'published' }; } },
    '../../../lib/server/publicPortfolios': { syncPublicPortfolioSnapshots() { calls.push('sync'); return { synced: 20 }; } },
  });
  const run = (action, authorization) => request(handler, { method: 'POST', query: { action }, authorization });
  assert.equal((await run('sync')).status, 401);
  assert.equal((await run('sync', 'Bearer wrong')).status, 401);
  assert.equal((await run('other', 'Bearer job-secret')).status, 400);
  assert.equal((await run('publish', 'Bearer job-secret')).status, 503);
  assert.deepEqual(calls, []);
  assert.equal((await run('sync', 'Bearer job-secret')).status, 200);
  canPublish = true;
  assert.equal((await run('publish', 'Bearer job-secret')).status, 200);
  assert.deepEqual(calls, ['sync', 'publish']);
});
