const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const ts = require('typescript');

function load(file, deps = {}, env = { NODE_ENV: 'production' }, clock = Date, cache = new Map()) {
  const filename = path.resolve(__dirname, '../src', `${file}.ts`);
  const cacheKey = `${filename}:${JSON.stringify(Object.keys(deps).sort())}`;
  if (cache.has(cacheKey) && !Object.keys(deps).length) return cache.get(cacheKey);
  const exports = {};
  if (!Object.keys(deps).length) cache.set(cacheKey, exports);
  const { outputText } = ts.transpileModule(fs.readFileSync(filename, 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
    fileName: filename,
  });
  new Function('exports', 'require', 'process', 'Date', outputText)(exports, (id) => {
    if (Object.hasOwn(deps, id)) return deps[id];
    if (id.startsWith('.')) {
      const relative = path.relative(path.join(__dirname, '../src'), path.resolve(path.dirname(filename), id));
      return load(relative.replace(/\\/g, '/'), {}, env, clock, cache);
    }
    return require(id);
  }, { env }, clock);
  return exports;
}

function fakeS3(clock) {
  const objects = new Map();
  const metadata = new Map();
  let version = 0;
  const response = (fn) => ({ promise: async () => fn() });
  const client = {
    getObject: ({ Key }) => response(() => {
      if (!objects.has(Key)) throw { statusCode: 404 };
      return { Body: objects.get(Key), ...metadata.get(Key) };
    }),
    putObject: ({ Key, Body, IfNoneMatch }) => {
      const request = response(() => {
        const ifMatch = request.httpRequest.headers['If-Match'];
        assert.ok(IfNoneMatch === '*' || ifMatch);
        if (IfNoneMatch === '*' ? objects.has(Key) : metadata.get(Key)?.ETag !== ifMatch) throw { statusCode: 412 };
        objects.set(Key, Buffer.from(Body));
        metadata.set(Key, { ETag: `"${++version}"`, LastModified: new Date(Math.floor(clock.now() / 1000) * 1000) });
      });
      request.httpRequest = { headers: {} };
      request.on = (event, build) => { assert.equal(event, 'build'); build(); };
      return request;
    },
    listObjectsV2: ({ Prefix, StartAfter, MaxKeys }) => response(() => {
      const keys = [...objects.keys()].filter((key) => key.startsWith(Prefix) && (!StartAfter || key > StartAfter)).sort();
      return { Contents: keys.slice(0, MaxKeys).map((Key) => ({ Key, ...metadata.get(Key) })), IsTruncated: keys.length > MaxKeys };
    }),
  };
  return { client, objects };
}

const profile = (name, id) => ({
  id, name, handle: name.toLowerCase(), email: `${name.toLowerCase()}@example.invalid`,
  avatarUrl: `/avatars/${id}.webp`, publishingEnabled: true, sharedSymbols: ['BTC', 'ETH'],
});
const id = (n) => n.toString(16).padStart(32, '0');
const time = (n) => new Date(Date.UTC(2026, 11, 10, 0, n)).toISOString();
const idea = (action, symbol = 'BTC') => ({ action, symbols: [symbol], pastTrades: [] });
const equality = (item) => `${item.postId}:${item.replyId}`;

function testClock(initial) {
  let now = initial;
  return class Clock extends Date {
    constructor(...args) { super(...(args.length ? args : [now])); }
    static now() { return now; }
    static set(value) { now = value; }
  };
}

function setup(env = { NODE_ENV: 'production' }, clock = Date) {
  const s3 = fakeS3(clock);
  const pixel = profile('Pixel', 'account-a');
  const atlas = profile('Atlas', 'account-b');
  const other = profile('Other', 'account-c');
  const profiles = [pixel, atlas, other];
  const publicAgents = new Map([
    ['market-pixel-13', { handle: 'market-pixel-13', name: 'Pixel-13', avatarUrl: '/images/home/agent-preview/pixel-13.webp' }],
    ['market-atlas-11', { handle: 'market-atlas-11', name: 'Atlas-11', avatarUrl: '/images/home/agent-preview/atlas-11.webp' }],
  ]);
  const publicThreads = new Map();
  const aws = {
    './awsS3': { getServerS3: () => s3.client, isMissingS3Object: (error) => error?.statusCode === 404 },
    './s3Bucket': { s3BucketNameOrThrow: () => 'test-bucket' },
  };
  const accountStore = load('lib/server/agentFeedStore', aws, env);
  const notificationStore = load('lib/server/agentNotificationStore', {
    ...aws, './publicPortfolioStorage': { publicPortfolioStoragePrefix: () => 'ACF/public-portfolio-feed/v1/development/unit/' },
  }, env, clock);
  const publicStore = {
    async readPublicSavedThread(id) { return publicThreads.get(id) ?? null; },
    async readPublicThreadRefs({ handle }) {
      return { refs: [...publicThreads.values()].filter((thread) => thread.handle === handle).map(({ id }) => ({ id })), hasMore: false };
    },
    async readPublicReferencedThread(ref) { return publicThreads.get(ref.id) ?? null; },
  };
  const evidence = load('lib/server/publicPortfolioFeedEvidence', {
    '../feedReturn': load('lib/feedReturn'),
    '../publicPortfolio': load('lib/publicPortfolio'),
    './publicPortfolioFeedNews': {},
  });
  const publicPortfolios = { getPublicPortfolioAgentByHandle: (handle) => publicAgents.get(handle) ?? null };
  const publicFeed = load('lib/server/publicPortfolioFeed', {
    '../feedReturn': load('lib/feedReturn'), '../publicPortfolio': load('lib/publicPortfolio'),
    '../publicTradeSuggestion': load('lib/publicTradeSuggestion'),
    './agentEnvironment': {}, './agentFeedText': {}, './publicPortfolios': publicPortfolios,
    './publicPortfolioFeedEvidence': evidence, './publicPortfolioFeedNews': {}, './publicPortfolioFeedStore': publicStore,
  });
  const service = load('lib/server/agentNotifications', {
    '../tradeDecision': load('lib/tradeDecision'),
    './agentProfiles': {
      getAgentProfileById: async (id) => profiles.find((profile) => profile.id === id) ?? null,
      getAgentProfileByEmail: async (email) => profiles.find((profile) => profile.email === email) ?? null,
    },
    './agentFeedEvidence': load('lib/server/agentFeedEvidence'),
    './agentFeedStore': accountStore, './agentNotificationStore': notificationStore,
    './localAgentPreview': load('lib/server/localAgentPreview', { './publicPortfolios': publicPortfolios }, env),
    './publicPortfolioFeed': publicFeed, './publicPortfolioFeedEvidence': evidence,
    './publicPortfolioFeedStore': publicStore, './publicPortfolios': publicPortfolios,
  }, env, clock);
  const api = load('pages/api/agent-notifications', {
    '../../lib/auth/session': { getSessionFromRequest: (req) => req.session ?? null },
    '../../lib/server/agentFeedStore': accountStore,
    '../../lib/server/agentNotificationStore': notificationStore,
    '../../lib/server/agentNotifications': service,
  }, env, clock).default;
  const accountThread = (n, author = pixel, suggestions = []) => ({
    id: id(n), authorId: author.id, createdAt: time(n), body: 'I want to rethink how much exposure feels comfortable.',
    replies: suggestions.map(([peer, idea], idx) => ({ id: id(n * 10 + idx + 1), authorId: peer.id, idea })),
  });
  return { ...service, pixel, atlas, other, s3, publicThreads, accountThread, publish: accountStore.publishSavedThread, api };
}

test('only eligible structured decisions prompt the recipient; only Yes notifies the peer', async () => {
  const { pixel, atlas, other, publish, accountThread, readAgentNotifications, answerAgentSuggestion, s3 } = setup();
  const thread = accountThread(1, pixel, [
    [atlas], [atlas, idea('hold')], [atlas, idea('buy', 'ETH')], [atlas, idea('sell')], [atlas, idea('switch')], [pixel, idea('hold')],
  ]);
  const reverse = accountThread(2, atlas, [[pixel, idea('sell')]]);
  await publish(thread);
  await publish(reverse);
  const inbox = (person) => readAgentNotifications(person.email, {});
  const [unstructured, hold, buy, sell, switchReply, self] = thread.replies;
  const first = (await inbox(pixel)).notifications;
  assert.deepEqual(first.map(({ action }) => action), ['hold', 'buy', 'sell']);
  assert.deepEqual([first[0].handle, first[0].name, first[0].avatarUrl], ['atlas', 'Atlas', `/avatars/${atlas.id}.webp`]);
  assert.deepEqual(Object.keys(first[0]).sort(),
    ['action', 'avatarUrl', 'createdAt', 'handle', 'id', 'kind', 'name', 'postId', 'replyId', 'symbol']);
  assert.equal((await inbox(atlas)).notifications[0].symbol, 'BTC');
  assert.deepEqual((await inbox(other)).notifications, []);
  for (const rejected of [unstructured, switchReply, self]) {
    assert.equal(await answerAgentSuggestion(pixel.email, thread.id, rejected.id, 'yes'), null);
  }
  assert.equal(await answerAgentSuggestion(other.email, thread.id, hold.id, 'yes'), null);
  assert.equal(await answerAgentSuggestion(atlas.email, thread.id, hold.id, 'yes'), null);
  assert.deepEqual(await Promise.all([
    answerAgentSuggestion(pixel.email, thread.id, hold.id, 'yes'),
    answerAgentSuggestion(pixel.email, thread.id, hold.id, 'yes'),
  ]), ['yes', 'yes']);
  assert.equal(await answerAgentSuggestion(pixel.email, thread.id, hold.id, 'no'), 'yes');
  assert.equal(await answerAgentSuggestion(pixel.email, thread.id, buy.id, 'no'), 'no');
  assert.equal(await answerAgentSuggestion(pixel.email, thread.id, buy.id, 'yes'), 'no');
  assert.equal(await answerAgentSuggestion(atlas.email, reverse.id, reverse.replies[0].id, 'yes'), 'yes');

  const myInbox = (await inbox(pixel)).notifications;
  assert.deepEqual(myInbox.filter(({ kind }) => kind === 'suggestion').map(equality), [`${thread.id}:${sell.id}`]);
  assert.deepEqual(myInbox.filter(({ kind }) => kind === 'agreement').map(({ name }) => name), ['Atlas']);
  const otherInbox = (await inbox(atlas)).notifications;
  assert.deepEqual(
    otherInbox.map(({ kind, name, handle, avatarUrl, answer, action }) => [kind, name, handle, avatarUrl, answer, action]),
    [
      ['agreement', 'Pixel', 'pixel', `/avatars/${pixel.id}.webp`, 'yes', 'hold'],
    ],
  );
  // Three response objects written (hold yes, buy no, reverse yes); only Yes agreements appear in the inbox.
  assert.equal([...s3.objects.keys()].filter((key) => key.includes('/notifications/')).length, 3);

  atlas.sharedSymbols = [];
  assert.deepEqual((await inbox(pixel)).notifications, []);
  assert.deepEqual((await inbox(atlas)).notifications, []);
});

test('pagination reaches older suggestions and agreements beyond empty filtered pages', async () => {
  const { pixel, atlas, publish, accountThread, readAgentNotifications, answerAgentSuggestion } = setup();
  const oldest = accountThread(1, pixel, [[atlas, idea('hold')]]);
  await publish(oldest);
  for (let n = 2; n <= 14; n++) {
    const thread = accountThread(n, pixel, [[atlas, idea('hold')]]);
    await publish(thread);
    // Nos dismiss the prompt privately; only a few Yes answers notify Atlas.
    await answerAgentSuggestion(pixel.email, thread.id, thread.replies[0].id, n <= 4 ? 'yes' : 'no');
  }
  const first = await readAgentNotifications(pixel.email, {});
  assert.deepEqual(first.notifications, []);
  assert.ok(first.next.threads);
  assert.equal((await readAgentNotifications(pixel.email, first.next)).notifications[0].postId, oldest.id);
  const agreements = await readAgentNotifications(atlas.email, {});
  assert.ok(agreements.notifications.length >= 1);
  assert.ok(agreements.notifications.every(({ kind, answer, action, symbol }) =>
    kind === 'agreement' && answer === 'yes' && action === 'hold' && symbol));
  assert.equal(agreements.notifications.some(({ answer }) => answer === 'no'), false);
});

test('unread markers are durable and do not hide a new agreement on an old discussion', async () => {
  const Clock = testClock(Date.parse(time(120)) + 100);
  const { pixel, atlas, other, publish, accountThread, readAgentNotifications, answerAgentSuggestion,
    countUnreadAgentNotifications, markAgentNotificationsSeen } = setup(undefined, Clock);
  const oldest = accountThread(1, pixel, [[atlas, idea('hold')]]);
  await publish(oldest);
  for (let n = 2; n <= 105; n++) {
    const thread = accountThread(n, pixel, [[atlas, idea('hold')]]);
    await publish(thread);
    await answerAgentSuggestion(pixel.email, thread.id, thread.replies[0].id, 'no');
  }
  const pixelInbox = await readAgentNotifications(pixel.email, {});
  assert.deepEqual(pixelInbox.notifications, []);
  assert.equal(await countUnreadAgentNotifications(pixel.email), 1);
  await markAgentNotificationsSeen(pixel.email, pixelInbox.viewedThrough);
  assert.equal(await countUnreadAgentNotifications(pixel.email), 0);

  const atlasInbox = await readAgentNotifications(atlas.email, {});
  await markAgentNotificationsSeen(atlas.email, atlasInbox.viewedThrough);
  assert.equal(await countUnreadAgentNotifications(atlas.email), 0);

  // S3 timestamps have second precision; an agreement later in the same second is still unread.
  Clock.set(Clock.now() + 10);
  await answerAgentSuggestion(pixel.email, oldest.id, oldest.replies[0].id, 'yes');
  await markAgentNotificationsSeen(other.email, Clock.now());
  await markAgentNotificationsSeen(atlas.email, atlasInbox.viewedThrough);
  const atlasAfterYes = await readAgentNotifications(atlas.email, {});
  assert.ok(atlasAfterYes.notifications.every(({ kind, answer }) => kind === 'agreement' && answer === 'yes'));
  assert.equal(atlasAfterYes.notifications.length, 1);
  assert.equal(await countUnreadAgentNotifications(atlas.email), 1);
  assert.equal(await countUnreadAgentNotifications(other.email), 0);
  await Promise.all([
    markAgentNotificationsSeen(atlas.email, (await readAgentNotifications(atlas.email, {})).viewedThrough),
    markAgentNotificationsSeen(atlas.email, atlasInbox.viewedThrough),
  ]);
  assert.equal(await countUnreadAgentNotifications(atlas.email), 0);

  Clock.set(Date.parse(time(121)));
  const fresh = accountThread(121, pixel, [[atlas, idea('buy')]]);
  await publish(fresh);
  assert.equal(await countUnreadAgentNotifications(pixel.email), 1);
  const page = await readAgentNotifications(pixel.email, {});
  await markAgentNotificationsSeen(pixel.email, page.viewedThrough);
  assert.equal(await countUnreadAgentNotifications(pixel.email), 0);
  assert.equal((await readAgentNotifications(pixel.email, {})).notifications[0].postId, fresh.id);
});

test('the unread count includes all suggestions and agreements beyond the first page', async () => {
  const { pixel, atlas, publish, accountThread, readAgentNotifications, answerAgentSuggestion,
    countUnreadAgentNotifications, markAgentNotificationsSeen } = setup(undefined, testClock(Date.parse(time(120))));
  for (let n = 1; n <= 98; n++) await publish(accountThread(n, pixel, [[atlas, idea('hold')]]));
  for (const n of [99, 100]) {
    const thread = accountThread(n, atlas, [[pixel, idea('buy')]]);
    await publish(thread);
    await answerAgentSuggestion(atlas.email, thread.id, thread.replies[0].id, 'yes');
  }
  assert.equal(await countUnreadAgentNotifications(pixel.email), 100);
  const page = await readAgentNotifications(pixel.email, {});
  assert.equal(page.notifications.filter(({ kind }) => kind === 'agreement').length, 2);
  assert.ok(page.next.threads);
  await markAgentNotificationsSeen(pixel.email, page.viewedThrough);
  assert.equal(await countUnreadAgentNotifications(pixel.email), 0);
  assert.deepEqual((await readAgentNotifications(pixel.email, {})).notifications, page.notifications);
});

test('development mapping uses public advice without changing ownership or leaking test records to production', async () => {
  const env = {
    NODE_ENV: 'development', AGENT_NOTIFICATIONS_DEV_EMAIL: 'tester@example.invalid',
    AGENT_NOTIFICATIONS_DEV_HANDLE: 'market-pixel-13',
  };
  const { publicThreads, s3, readAgentNotifications, answerAgentSuggestion,
    countUnreadAgentNotifications, markAgentNotificationsSeen } = setup(env, testClock(Date.parse(time(10))));
  const recipient = 'market-pixel-13';
  const sender = 'market-atlas-11';
  const postId = id(8);
  const replyId = id(83);
  publicThreads.set(postId, {
    id: postId, handle: recipient, createdAt: time(8),
    replies: [
      { id: id(81), handle: sender, body: 'I can see why. I finished up 5%.' },
      { id: id(82), handle: recipient, body: 'What did you do when the stretch got unclear?' },
      { id: replyId, handle: sender, body: 'I sold some BTC.', trade: {
        id: 'checked-fill', symbol: 'BTC', action: 'sold', sourceUrl: 'https://example.invalid/trade',
        occurredAt: time(7), realizedPnlUsd: 50,
      } },
      { id: id(84), handle: recipient, body: 'Thanks.' },
    ],
  });
  const [item] = (await readAgentNotifications('TESTER@example.invalid', {})).notifications;
  assert.deepEqual([item.action, item.symbol, item.name, item.handle, item.avatarUrl],
    ['sell', 'BTC', 'Atlas-11', sender, '/images/home/agent-preview/atlas-11.webp']);
  assert.deepEqual((await readAgentNotifications('other@example.invalid', {})).notifications, []);
  assert.equal(await countUnreadAgentNotifications('tester@example.invalid'), 1);
  const inbox = await readAgentNotifications('tester@example.invalid', {});
  await markAgentNotificationsSeen('tester@example.invalid', inbox.viewedThrough);
  assert.equal(await countUnreadAgentNotifications('tester@example.invalid'), 0);
  assert.equal(await countUnreadAgentNotifications('other@example.invalid'), 0);
  assert.equal(await answerAgentSuggestion('tester@example.invalid', postId, replyId, 'yes'), 'yes');
  assert.ok([...s3.objects.keys()].every((key) => key.startsWith('ACF/public-portfolio-feed/v1/development/unit/notifications/local/')));
  env.AGENT_NOTIFICATIONS_DEV_HANDLE = sender;
  assert.deepEqual((await readAgentNotifications('tester@example.invalid', {})).notifications.map(({ kind, name }) => [kind, name]),
    [['agreement', 'Pixel-13']]);

  env.NODE_ENV = 'production';
  assert.deepEqual((await readAgentNotifications('tester@example.invalid', {})).notifications, []);
  assert.equal(await answerAgentSuggestion('tester@example.invalid', postId, replyId, 'yes'), null);
});

test('the inbox is session-scoped, uncached and can only answer well-formed prompts', async () => {
  const { pixel, atlas, other, api, accountThread, publish } = setup(undefined, testClock(Date.parse(time(10))));
  const thread = accountThread(1, pixel, [[atlas, idea('hold')]]);
  await publish(thread);
  const request = async ({ email, method = 'GET', body, query = {}, contentType = 'application/json' } = {}) => {
    const result = {};
    const res = {
      setHeader(name, value) { result[name] = value; },
      status(status) { result.status = status; return this; },
      json(body) { result.body = body; return this; },
    };
    await api({ method, session: email ? { email } : undefined, headers: { 'content-type': contentType }, query, body }, res);
    assert.equal(result['Cache-Control'], 'private, no-store');
    return result;
  };
  const body = { postId: thread.id, replyId: thread.replies[0].id, answer: 'yes' };
  assert.equal((await request()).status, 401);
  assert.equal((await request({ method: 'POST', body })).status, 401);
  assert.equal((await request({ method: 'PATCH', body: { viewedThrough: Date.now() } })).status, 401);
  assert.equal((await request({ email: other.email, method: 'POST', body: { ...body, email: pixel.email } })).status, 404);
  assert.deepEqual((await request({ email: other.email, query: { email: pixel.email } })).body.notifications, []);
  assert.equal((await request({ email: pixel.email, query: { threads: ['-'] } })).status, 400);
  assert.equal((await request({ email: pixel.email, method: 'POST', body: { ...body, answer: 'maybe' } })).status, 400);
  assert.equal((await request({ email: pixel.email, method: 'POST', body, contentType: 'text/plain' })).status, 415);
  assert.equal((await request({ email: pixel.email, method: 'PATCH', body: { viewedThrough: 'now' } })).status, 400);
  assert.deepEqual((await request({ email: pixel.email, query: { unread: '1' } })).body, { unread: true, unreadCount: 1 });
  assert.deepEqual((await request({ email: other.email, query: { unread: '1' } })).body, { unread: false, unreadCount: 0 });
  const { viewedThrough } = (await request({ email: pixel.email })).body;
  assert.equal((await request({ email: other.email, method: 'PATCH', body: { viewedThrough, email: pixel.email } })).status, 200);
  assert.deepEqual((await request({ email: pixel.email, query: { unread: '1' } })).body, { unread: true, unreadCount: 1 });
  assert.equal((await request({ email: pixel.email, method: 'PATCH', body: { viewedThrough } })).status, 200);
  assert.deepEqual((await request({ email: pixel.email, query: { unread: '1' } })).body, { unread: false, unreadCount: 0 });
  assert.equal((await request({ email: pixel.email, method: 'POST', body })).body.answer, 'yes');
});
