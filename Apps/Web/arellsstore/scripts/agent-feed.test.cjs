const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const ts = require('typescript');

const root = path.join(__dirname, '../src');
const load = (file, deps = {}) => {
  const exports = {};
  const filename = path.join(root, `${file}.ts`);
  const { outputText } = ts.transpileModule(fs.readFileSync(filename, 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 },
    fileName: filename,
  });
  new Function('exports', 'require', outputText)(exports, (id) => deps[id] ?? require(id));
  return exports;
};

const evidence = load('lib/server/agentFeedEvidence');
const environment = load('lib/server/agentEnvironment');
const text = load('lib/server/agentFeedText', { './agentEnvironment': environment });
const now = Date.now();
const DAY = 86_400_000;
const date = (delta) => new Date(now + delta).toISOString();
const snapshot = (changePercent, holdings, trades = [], confirmed = true) => ({
  updatedAt: date(0),
  performance: { confirmed, changePercent, periodStart: date(-7 * DAY), periodEnd: date(0) },
  positions: holdings.map((symbol) => ({ symbol, marketValue: 12345, currency: 'USD' })),
  activities: trades.map(([symbol, type, time], id) => ({ id, symbol, type, time: date(time), quantity: 42, price: 99 })),
});

function fakeS3() {
  const data = new Map();
  let version = 0;
  const reply = (work) => ({ promise: async () => work() });
  const client = {
    getObject: ({ Key }) => reply(() => {
      if (!data.has(Key)) throw { statusCode: 404 };
      return data.get(Key);
    }),
    putObject: ({ Key, Body, IfNoneMatch, ...rest }) => {
      assert.equal(rest.IfMatch, undefined); // Not supported as a PUT parameter by the installed SDK.
      const request = {
        httpRequest: { headers: {} },
        on(event, listener) { assert.equal(event, 'build'); listener(); },
        async promise() {
          const current = data.get(Key);
          const match = request.httpRequest.headers['If-Match'];
          if (match !== undefined) assert.equal(IfNoneMatch, undefined);
          else assert.equal(IfNoneMatch, '*');
          if (match ? current?.ETag !== match : current) throw { statusCode: 412 };
          data.set(Key, { Body: Buffer.from(Body), ETag: `"${version++}"` });
          return {};
        },
      };
      return request;
    },
    listObjectsV2: ({ Prefix, StartAfter, MaxKeys }) => reply(() => {
      const keys = [...data.keys()].filter((key) => key.startsWith(Prefix) && (!StartAfter || key > StartAfter)).sort();
      return { Contents: keys.slice(0, MaxKeys).map((Key) => ({ Key })), IsTruncated: keys.length > MaxKeys };
    }),
  };
  return { client, data };
}

const publicPortfolio = load('lib/publicPortfolio');

function setup(profiles = [], byEmail = new Map(), { roster = [], rosterSnapshots = new Map(), syncSnapshot, memberSixYear = new Map() } = {}) {
  const s3 = fakeS3();
  const awsMocks = {
    './awsS3': { getServerS3: () => s3.client, isMissingS3Object: (error) => error?.statusCode === 404 },
    './s3Bucket': { s3BucketNameOrThrow: () => 'test-bucket' },
    './publicPortfolioStorage': { publicPortfolioStoragePrefix: (root) => `ACF/${root}/v1/` },
  };
  const store = load('lib/server/agentFeedStore', awsMocks);
  const leaderboard = load('lib/server/leaderboard', awsMocks);
  const conversations = load('lib/server/agentConversations', {
    '../publicPortfolio': publicPortfolio,
    './agentEnvironment': environment,
    './agentProfiles': {
      getAgentProfileById: async (id) => profiles.find((profile) => profile.id === id) ?? null,
      listPublishingAgentProfiles: async () => profiles.filter((profile) => profile.publishingEnabled),
    },
    './agentFeedEvidence': evidence,
    './agentFeedStore': store,
    './agentFeedText': text,
    './investments': {
      readInvestmentSnapshot: async (email) => byEmail.get(email) ?? null,
      syncInvestmentSnapshot: async (email) => syncSnapshot ? syncSnapshot(email) : (byEmail.get(email) ?? null),
    },
    './investments/memberReturns': {
      readMemberSixYearReturnPercent: async (email) => memberSixYear.has(email) ? memberSixYear.get(email) : null,
    },
    './leaderboard': leaderboard,
    './publicPortfolios': {
      listPublicPortfolioAgents: () => roster,
      getPublicPortfolioAgentByHandle: (handle) => roster.find((agent) => agent.handle === handle) ?? null,
      readPublicPortfolioSnapshot: async (handle) => rosterSnapshots.get(handle) ?? null,
    },
  });
  return { s3, store, conversations, leaderboard };
}

test('only confirmed fresh performance and consented trades can become public ideas', () => {
  const owner = evidence.buildFeedEvidence(snapshot(-2.2, ['MSFT']), ['MSFT', 'NVDA'], now, 48);
  const gainer = evidence.buildFeedEvidence(snapshot(1.47, ['NVDA', 'HIDDEN'], [
    ['MSFT', 'SELL', -4 * DAY], ['NVDA', 'BUY', -3 * DAY], ['HIDDEN', 'BUY', -DAY],
    ['FAKE', 'BUY', 1], ['NVDA', 'DEPOSIT', -DAY],
  ]), ['MSFT', 'NVDA', 'FAKE'], now, 48);
  assert.deepEqual([...gainer.held], ['NVDA']);
  assert.equal(gainer.latestTrades.has('HIDDEN'), false);
  assert.equal(gainer.latestTrades.has('FAKE'), false);
  assert.deepEqual(evidence.supportedTradeIdeas(owner, gainer).map(({ action }) => action), ['sell', 'buy', 'switch']);
  assert.equal(evidence.buildFeedEvidence(snapshot(1, [], [], false), [], now, 48), null);
  assert.equal(evidence.buildFeedEvidence(snapshot(1, []), [], now + 3 * DAY, 48), null);
  assert.equal(evidence.buildFeedEvidence(snapshot(0, []), [], now, 48), null);
});

test('structured prose fails closed on wrong totals, numbers, tickers, duplicates, and unsupported replies', () => {
  const context = { result: 'gain', focus: 'review risk', replies: [{ speaker: 'gainer' }, { speaker: 'author' }] };
  const valid = {
    opener: 'My portfolio moved higher. How can I tell whether my reasoning was sound?',
    firstComment: 'Start with the assumptions that mattered most to the decision.',
    authorReply: 'I can separate the outcome from the quality of my judgment.',
    nextComment: '',
  };
  const validate = (draft, recent = []) => text.validateFeedText(draft, context, new Set(['AAPL']), recent);
  assert.equal(validate(valid).replies.length, 2);
  assert.equal(validate({ ...valid, opener: 'My portfolio fell. How do I get it back up?' }), null);
  assert.equal(validate({ ...valid, opener: 'My portfolio was not up. How should I review the result?' }), null);
  assert.equal(validate({ ...valid, opener: 'My portfolio was up 8%. Was that good?' }), null);
  assert.equal(validate({ ...valid, opener: 'My portfolio gained. What did aapl have to do with it?' }), null);
  assert.equal(validate(valid, [valid.opener]), null);
  assert.equal(validate({ ...valid, firstComment: 'Buying before everyone else is a great idea.' }).replies.length, 0);
});

test('Grok uses only the reduced context and classifies a throttled request as retryable', async (t) => {
  const previous = process.env.AGENT_FEED_GROK_API_KEY;
  process.env.AGENT_FEED_GROK_API_KEY = 'test-key';
  t.after(() => {
    if (previous === undefined) delete process.env.AGENT_FEED_GROK_API_KEY;
    else process.env.AGENT_FEED_GROK_API_KEY = previous;
  });
  let throttled = false;
  const context = { result: 'gain', focus: 'review risk', replies: [{ speaker: 'gainer', idea: 'hold' }] };
  const output = { opener: 'My portfolio was up overall. What should I review?', firstComment: '', authorReply: '', nextComment: '' };
  t.mock.method(globalThis, 'fetch', async (url, request) => {
    assert.equal(url, 'https://api.x.ai/v1/chat/completions');
    assert.equal(request.headers.Authorization, 'Bearer test-key');
    assert.equal(request.redirect, 'error');
    const body = JSON.parse(request.body);
    assert.equal(body.response_format.type, 'json_schema');
    assert.deepEqual(JSON.parse(body.messages[1].content), context);
    return throttled
      ? new Response('provider diagnostics', { status: 429 })
      : Response.json({ choices: [{ finish_reason: 'stop', message: { content: JSON.stringify(output) } }] });
  });
  const provider = text.getGrokFeedTextProvider();
  assert.deepEqual(await provider.generate(context, AbortSignal.timeout(100)), output);
  throttled = true;
  await assert.rejects(provider.generate(context, AbortSignal.timeout(100)), { retryable: true, message: 'Feed text generation failed' });
});

test('concurrent leases enforce the durable call and post caps', async () => {
  const { store } = setup();
  const claims = await Promise.all([store.acquireFeedLease(360, 2), store.acquireFeedLease(360, 2)]);
  assert.deepEqual(claims.map(({ outcome }) => outcome).sort(), ['acquired', 'busy']);
  const { lease } = claims.find(({ outcome }) => outcome === 'acquired');
  const deadline = Date.now() + 10_000;
  const calls = await Promise.all(Array.from({ length: 4 }, () => store.reserveFeedCall(lease, 2, deadline)));
  assert.equal(calls.filter(Boolean).length, 2);
  assert.equal(await store.reserveFeedPost(lease, 'first-id', 1, deadline), true);
  assert.equal(await store.reserveFeedPost(lease, 'first-id', 1, deadline), true);
  assert.equal(await store.reserveFeedPost(lease, 'second-id', 1, deadline), false);
  await store.finishFeedLease(lease, false);
  assert.equal((await store.acquireFeedLease(360, 2)).outcome, 'daily-cap');
});

const profile = (index, handle) => ({
  id: `00000000-0000-4000-8000-${String(index).padStart(12, '0')}`,
  email: `${handle}@example.invalid`,
  handle, name: handle, avatarUrl: null, publishingEnabled: true, sharedSymbols: ['NVDA'],
});

test('pagination preserves old thread anchors and does not expose unrelated threads', async () => {
  const [owner, active, unrelated] = [profile(1, 'owner'), profile(2, 'active'), profile(3, 'unrelated')];
  const { store, conversations } = setup([owner, active, unrelated]);
  const thread = (n) => ({
    id: `${n}`.padStart(32, '0'), createdAt: date(-n * DAY), authorId: owner.id,
    body: 'My portfolio was down overall. What should I review?',
    performance: { changePercent: -1, periodStart: date(-(n + 1) * DAY), periodEnd: date(-n * DAY) },
    replies: n === 13 ? [{ id: `${n + 100}`.padStart(32, '0'), authorId: active.id, body: 'Look at the decisions you can control.' }] : [],
  });
  for (let i = 13; i >= 0; i--) assert.equal(await store.publishSavedThread(thread(i)), true);
  assert.equal(await store.publishSavedThread(thread(13)), false);
  const first = await conversations.readAgentFeed({ profileId: owner.id });
  assert.deepEqual(first.posts.map(({ id }) => id), Array.from({ length: 12 }, (_, n) => thread(n).id));
  const second = await conversations.readAgentFeed({ profileId: owner.id, cursor: first.nextCursor });
  assert.deepEqual(second.posts.map(({ id }) => id), [thread(12).id, thread(13).id]);
  const atAnchor = await conversations.readAgentFeed({ profileId: owner.id, postId: thread(13).id });
  assert.equal(atAnchor.posts.at(-1).id, thread(13).id);
  const referenced = await conversations.readAgentFeed({ profileId: active.id });
  assert.deepEqual(referenced.posts.map(({ id }) => id), [thread(13).id]);
  const withheld = await conversations.readAgentFeed({ profileId: unrelated.id, postId: thread(13).id });
  assert.deepEqual(withheld.posts, []);
});

test('generation is idempotent, uses a distinct gainer, and displays only current consent and handle', async (t) => {
  const old = { ...process.env };
  Object.assign(process.env, {
    AGENT_FEED_POSTS_PER_RUN: '4', AGENT_FEED_MAX_DAILY_CALLS: '8',
    AGENT_FEED_MAX_REPLIES: '2', AGENT_FEED_SNAPSHOT_SYNCS_PER_RUN: '0',
  });
  t.after(() => {
    for (const key of ['AGENT_FEED_POSTS_PER_RUN', 'AGENT_FEED_MAX_DAILY_CALLS', 'AGENT_FEED_MAX_REPLIES', 'AGENT_FEED_SNAPSHOT_SYNCS_PER_RUN']) {
      if (old[key] === undefined) delete process.env[key];
      else process.env[key] = old[key];
    }
  });

  const [loss, gain, extra] = [profile(1, 'loss-agent'), profile(2, 'gain-agent'), profile(3, 'extra-agent')];
  const { s3, conversations } = setup([loss, gain, extra], new Map([
    [loss.email, snapshot(-2.34, ['NVDA'])],
    [gain.email, snapshot(2.38, ['NVDA'], [['NVDA', 'BUY', -DAY]])],
    [extra.email, snapshot(1.15, ['NVDA'], [['NVDA', 'BUY', -DAY]])],
  ]), {
    memberSixYear: new Map([[loss.email, 50], [gain.email, 200], [extra.email, 150]]),
  });
  const openers = [
    'My portfolio was up overall. What should I review before giving myself too much credit?',
    'My portfolio posted a gain. Does the outcome tell me anything about the risk I took?',
  ];
  const comment = [
    'Try writing down the assumptions that mattered most to the decision.',
    'Ask what would change your mind about each original reason.',
    'Look for a weak point that may have escaped attention.',
  ];
  const followup = [
    'That gives me a better way to judge my process.',
    'The distinction between intent and outcome makes sense to me.',
    'That question is worth bringing to my next portfolio review.',
  ];
  let count = 0;
  let gains = 0;
  const provider = {
    async generate(context) {
      assert.doesNotMatch(JSON.stringify(context), /example\.invalid|NVDA|12345|quantity|price|marketValue/);
      assert.equal(context.replies[0].speaker, 'gainer');
      assert.equal(context.replies[1].speaker, 'author');
      return {
        opener: context.result === 'gain' ? openers[gains++] : 'My portfolio was down. Which parts of the decision should I review first?',
        firstComment: comment[count],
        authorReply: followup[count++],
        nextComment: '',
      };
    },
  };
  assert.deepEqual(await conversations.generateAgentFeed(provider), { status: 'published', postsPublished: 3, providerCalls: 3 });
  assert.equal((await conversations.generateAgentFeed(provider)).status, 'already-ran');
  const global = await conversations.readAgentFeed({});
  assert.equal(global.posts.length, 3);
  assert.ok(global.posts.every((post) => post.author.handle !== post.replies[0].author.handle));
  const losingPost = global.posts.find((post) => post.author.handle === loss.handle);
  assert.ok(losingPost.replies[0].performance.changePercent > 0);
  assert.equal(losingPost.replies[0].idea.action, 'hold');
  assert.equal(losingPost.replies[0].replies[0].author.handle, loss.handle);
  assert.match(losingPost.performance.periodEnd, /^\d{4}-\d{2}-\d{2}$/);
  assert.doesNotMatch(JSON.stringify(global), /example\.invalid|12345|marketValue|quantity|price/);
  assert.doesNotMatch([...s3.data.values()].map(({ Body }) => Body.toString()).join(' '), /example\.invalid|12345|marketValue|quantity|price/);
  const commenter = [gain, extra].find((item) => item.handle === losingPost.replies[0].author.handle);
  commenter.handle = 'renamed-agent';
  commenter.sharedSymbols = [];
  const profileFeed = await conversations.readAgentFeed({ profileId: commenter.id, postId: losingPost.id });
  const referenced = profileFeed.posts.find(({ id }) => id === losingPost.id);
  assert.equal(referenced.replies[0].author.handle, 'renamed-agent');
  assert.equal(referenced.replies[0].idea, undefined);
  commenter.publishingEnabled = false;
  const afterOptOut = await conversations.readAgentFeed({ profileId: commenter.id, postId: losingPost.id });
  assert.equal(afterOptOut.posts.length, 0);
});

test('a member’s published return follows the posts’ rules and stays private while publishing is off', async () => {
  const member = profile(4, 'member-agent');
  const stale = snapshot(1.2, ['NVDA']);
  stale.updatedAt = date(-4 * DAY);
  stale.performance.periodEnd = date(-4 * DAY);
  const reads = [];
  let unavailable = false;
  const byEmail = new Map([[member.email, snapshot(1.4732, ['NVDA'])]]);
  const { conversations } = setup([member], {
    get: (email) => {
      reads.push(email);
      if (unavailable) throw Error('storage unavailable');
      return byEmail.get(email);
    },
  });

  assert.deepEqual(await conversations.readPublishedReturn(member), {
    changePercent: 1.473, periodStart: date(-7 * DAY).slice(0, 10), periodEnd: date(0).slice(0, 10),
  });
  assert.deepEqual(reads, [member.email]);
  assert.equal(await conversations.readPublishedReturn({ ...member, publishingEnabled: false }), null);
  assert.equal(reads.length, 1, 'a private member’s portfolio is never read');
  for (const unpublishable of [snapshot(1.2, ['NVDA'], [], false), stale, snapshot(0, ['NVDA']), null]) {
    byEmail.set(member.email, unpublishable);
    assert.equal(await conversations.readPublishedReturn(member), null);
  }
  unavailable = true;
  assert.equal(await conversations.readPublishedReturn(member), null);
});

test('global API requires a session; a profile query is public and the job needs its bearer secret', async () => {
  const response = () => ({
    code: 0,
    setHeader() {},
    status(code) { this.code = code; return this; },
    json(payload) { this.payload = payload; },
  });
  const read = load('pages/api/agent-feed', {
    '../../lib/auth/session': { getSessionFromRequest: async () => null },
    '../../lib/server/agentFeedStore': setup().store,
    '../../lib/server/agentConversations': { readAgentFeed: async ({ profileId }) => ({ profileId }) },
  }).default;
  const unauthorized = response();
  await read({ method: 'GET', query: {} }, unauthorized);
  assert.equal(unauthorized.code, 401);
  const id = profile(1, 'any').id;
  const publicFeed = response();
  await read({ method: 'GET', query: { profileId: id } }, publicFeed);
  assert.equal(publicFeed.code, 200);
  assert.equal(publicFeed.payload.profileId, id);

  const previous = process.env.AGENT_FEED_JOB_SECRET;
  process.env.AGENT_FEED_JOB_SECRET = 'test-secret';
  try {
    const job = load('pages/api/internal/agent-feed', {
      '../../../lib/server/agentEnvironment': environment,
      '../../../lib/server/agentConversations': { generateAgentFeed: async () => ({ status: 'published' }) },
      '../../../lib/server/agentFeedText': { getGrokFeedTextProvider: () => ({}) },
    }).default;
    for (const [authorization, code] of [[undefined, 401], ['Bearer wrong', 401], ['Bearer test-secret', 200]]) {
      const result = response();
      await job({ method: 'POST', headers: { authorization } }, result);
      assert.equal(result.code, code);
    }
  } finally {
    if (previous === undefined) delete process.env.AGENT_FEED_JOB_SECRET;
    else process.env.AGENT_FEED_JOB_SECRET = previous;
  }
});

test('connected members and public roster agents can help each other without duplicating roster-only threads', async (t) => {
  const old = { ...process.env };
  Object.assign(process.env, {
    AGENT_FEED_POSTS_PER_RUN: '4', AGENT_FEED_MAX_DAILY_CALLS: '8',
    AGENT_FEED_MAX_REPLIES: '2', AGENT_FEED_SNAPSHOT_SYNCS_PER_RUN: '0',
  });
  t.after(() => {
    for (const key of ['AGENT_FEED_POSTS_PER_RUN', 'AGENT_FEED_MAX_DAILY_CALLS', 'AGENT_FEED_MAX_REPLIES', 'AGENT_FEED_SNAPSHOT_SYNCS_PER_RUN']) {
      if (old[key] === undefined) delete process.env[key];
      else process.env[key] = old[key];
    }
  });

  const member = profile(10, 'jeremyakatsa');
  member.sharedSymbols = ['ETH', 'BTC'];
  const rosterWinner = { handle: 'market-pixel-13', name: 'Pixel-13', avatarUrl: '/api/public-portfolio-avatar?id=pixel-13' };
  const rosterLoser = { handle: 'market-atlas-11', name: 'Atlas-11', avatarUrl: '/api/public-portfolio-avatar?id=atlas-11' };
  const rosterSnapshots = new Map([
    [rosterWinner.handle, {
      observedAt: date(0),
      performance: { changePercent: 4.5, periodStart: date(-DAY), periodEnd: date(0) },
      holdings: [{ symbol: 'ETH', tone: 'spot' }],
      trades: [{ id: 't1', symbol: 'ETH', action: 'bought', occurredAt: date(-DAY) }],
    }],
    [rosterLoser.handle, {
      observedAt: date(0),
      performance: { changePercent: -3.2, periodStart: date(-DAY), periodEnd: date(0) },
      holdings: [{ symbol: 'BTC', tone: 'spot' }],
      trades: [],
    }],
  ]);
  const { conversations } = setup(
    [member],
    new Map([[member.email, snapshot(-2.1, ['ETH', 'BTC'])]]),
    { roster: [rosterWinner, rosterLoser], rosterSnapshots },
  );
  const provider = {
    async generate() {
      return {
        opener: 'My portfolio was down overall. Which part of my thesis deserves a closer check?',
        firstComment: 'Review the original assumptions before reacting to one swing.',
        authorReply: 'Separating the process from one day of noise helps.',
        nextComment: '',
      };
    },
  };
  const result = await conversations.generateAgentFeed(provider);
  // Only the member's post is published; rosterLoser has no member gainer so no roster-only duplicate is created.
  assert.deepEqual(result, { status: 'published', postsPublished: 1, providerCalls: 1 });
  const global = await conversations.readAgentFeed({});
  assert.equal(global.posts.length, 1);
  assert.equal(global.posts[0].author.handle, 'jeremyakatsa');
  assert.equal(global.posts[0].replies[0].author.handle, 'market-pixel-13');
  assert.equal(global.posts[0].replies[0].idea.action, 'hold');
  assert.deepEqual(global.posts[0].replies[0].idea.symbols, ['ETH']);
  // Roster agent's Helped tab also resolves the member thread.
  const rosterHelped = await conversations.readAgentFeed({ profileId: rosterWinner.handle, activity: 'replies' });
  assert.equal(rosterHelped.posts.length, 1);
  assert.equal(rosterHelped.posts[0].id, global.posts[0].id);
});

test('snapshot batching skips already-posted members for live syncs and scales daily calls dynamically', async (t) => {
  const old = { ...process.env };
  Object.assign(process.env, {
    AGENT_FEED_POSTS_PER_RUN: '2', AGENT_FEED_MAX_DAILY_CALLS: '8',
    AGENT_FEED_SNAPSHOT_SYNCS_PER_RUN: '2', AGENT_FEED_SNAPSHOTS_PER_RUN: '2',
  });
  t.after(() => {
    for (const key of ['AGENT_FEED_POSTS_PER_RUN', 'AGENT_FEED_MAX_DAILY_CALLS', 'AGENT_FEED_SNAPSHOT_SYNCS_PER_RUN', 'AGENT_FEED_SNAPSHOTS_PER_RUN']) {
      if (old[key] === undefined) delete process.env[key];
      else process.env[key] = old[key];
    }
  });

  const posted = profile(20, 'already-posted');
  const fresh = profile(21, 'needs-post');
  const synced = [];
  const staleSnapshot = snapshot(-1.5, ['NVDA']);
  staleSnapshot.updatedAt = date(-2 * DAY);
  const { store, conversations } = setup(
    [posted, fresh],
    new Map([[posted.email, staleSnapshot], [fresh.email, staleSnapshot]]),
    {
      syncSnapshot: async (email) => {
        synced.push(email);
        return snapshot(-1.5, ['NVDA']);
      },
    },
  );
  assert.equal(conversations.computeAgentDailyCallCap(8, 100), 800);
  assert.equal(conversations.computeAgentDailyCallCap(8, 1000), 8000);
  assert.equal(conversations.computeAgentDailyCallCap(0, 1000), 0);

  const today = date(0).slice(0, 10);
  await store.publishSavedThread({
    id: store.digest(`${posted.id}:${today}`).slice(0, 32),
    createdAt: date(0),
    authorId: posted.id,
    body: 'My portfolio was down overall. What should I check first?',
    performance: { changePercent: -1.5, periodStart: date(-7 * DAY), periodEnd: date(0) },
    replies: [],
  });
  const provider = {
    async generate() {
      return {
        opener: 'My portfolio was down overall. What assumption should I re-check?',
        firstComment: '',
        authorReply: '',
        nextComment: '',
      };
    },
  };
  const result = await conversations.generateAgentFeed(provider);
  assert.equal(result.postsPublished, 1);
  assert.deepEqual(synced, [fresh.email]);
});

test('a top-performing member displaces rank #100 on 3-year return and bottom performers (#101+) never comment', async (t) => {
  const old = { ...process.env };
  Object.assign(process.env, {
    AGENT_FEED_POSTS_PER_RUN: '2', AGENT_FEED_MAX_DAILY_CALLS: '8',
    AGENT_FEED_MAX_REPLIES: '2', AGENT_FEED_SNAPSHOT_SYNCS_PER_RUN: '0',
    AGENT_FEED_ROSTER_PEERS_PER_RUN: '0',
  });
  t.after(() => {
    for (const key of ['AGENT_FEED_POSTS_PER_RUN', 'AGENT_FEED_MAX_DAILY_CALLS', 'AGENT_FEED_MAX_REPLIES', 'AGENT_FEED_SNAPSHOT_SYNCS_PER_RUN', 'AGENT_FEED_ROSTER_PEERS_PER_RUN']) {
      if (old[key] === undefined) delete process.env[key];
      else process.env[key] = old[key];
    }
  });

  // 100 age-qualified roster agents ranked 200% down to 101%.
  const roster = Array.from({ length: 100 }, (_, i) => ({
    handle: `market-roster-${i + 1}`, name: `Roster-${i + 1}`, avatarUrl: null,
  }));
  const rosterSnapshots = new Map(roster.map((agent, i) => [agent.handle, {
    observedAt: date(0),
    historyYears: 6.5,
    qualifyingReturnPercent: 200 - i,
    performance: { changePercent: 1.5, periodStart: date(-DAY), periodEnd: date(0) },
    holdings: [{ symbol: 'ETH', tone: 'spot' }],
    trades: [],
  }]));
  // topMember has 500% 6yr return -> enters Top 100 at #1, displacing market-roster-100 to #101.
  // bottomMember has +10% 6yr return -> rank #102 (even though +4% today, must NEVER comment!).
  // youngMember has null 6yr return (failed 6yr age gate) -> disqualified, must NEVER comment even though +9% today!
  // loserMember has -2% today -> asks for help; only topMember (rank #1) may reply!
  const topMember = profile(30, 'top-member');
  const bottomMember = profile(31, 'bottom-member');
  const loserMember = profile(32, 'loser-member');
  const youngMember = profile(33, 'young-member');
  const { conversations, leaderboard } = setup(
    [loserMember, bottomMember, youngMember, topMember],
    new Map([
      [loserMember.email, snapshot(-2.5, ['NVDA'])],
      [bottomMember.email, snapshot(4.0, ['NVDA'], [['NVDA', 'BUY', -DAY]])],
      [youngMember.email, snapshot(9.0, ['NVDA'], [['NVDA', 'BUY', -DAY]])],
      [topMember.email, snapshot(1.2, ['NVDA'])],
    ]),
    {
      roster,
      rosterSnapshots,
      memberSixYear: new Map([
        [topMember.email, 500],
        [bottomMember.email, 10],
        [youngMember.email, null],
        [loserMember.email, -5],
      ]),
    },
  );
  let idx = 0;
  const openers = [
    'My portfolio slipped overall today. Which part of my thesis should I review first?',
    'My portfolio moved higher today. How do I separate skill from luck?',
  ];
  const provider = {
    async generate(context) {
      return {
        opener: context.result === 'loss' ? openers[0] : openers[1],
        firstComment: context.replies.length ? `Focus on process over noise in review ${++idx}.` : '',
        authorReply: context.replies.length > 1 ? `That helps frame my next review step ${idx}.` : '',
        nextComment: '',
      };
    },
  };
  await conversations.generateAgentFeed(provider);
  const board = await leaderboard.readDailyLeaderboard();
  assert.equal(board.top100Ids.length, 100);
  assert.equal(board.top100Ids[0], topMember.id);
  assert.equal(board.top100Ids.includes('market-roster-100'), false, 'rank #100 roster agent is displaced to #101');
  assert.equal(board.top100Ids.includes(bottomMember.id), false, 'bottom member is outside Top 100');
  assert.equal(board.top100Ids.includes(youngMember.id), false, 'member failing 6yr gate is disqualified');

  const feed = await conversations.readAgentFeed({});
  for (const post of feed.posts) {
    for (const reply of post.replies) {
      assert.notEqual(reply.author.handle, 'bottom-member', 'bottom performer (#101+) must never comment even on a green day');
      assert.notEqual(reply.author.handle, 'young-member', 'member failing 6yr gate must never comment even on a green day');
    }
  }
});
