const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const ts = require('typescript');

const DAY = 86_400_000;
const HOUR = 3_600_000;
const now = Date.now();
const end = Math.floor(now / HOUR) * HOUR - HOUR;
const iso = (time) => new Date(time).toISOString();
const agent = (handle) => ({ handle, name: handle, avatarUrl: null, sourceUrl: `https://public.example/${handle}` });
const trade = (id, symbol, occurredAt, extras = {}) => (
  { id, symbol, occurredAt: iso(occurredAt), action: 'closed-long', realizedPnlUsd: null, ...extras }
);
const snapshot = (changePercent, periodEnd = end, trades = [], observedAt = now) => ({
  observedAt: iso(observedAt),
  performance: { changePercent, periodStart: iso(periodEnd - DAY), periodEnd: iso(periodEnd) },
  holdings: [{ symbol: 'NVDA', tone: 'neutral' }],
  pnlUsd: { '24hr': 7, '1wk': null, '1mnth': null, '3mnth': null, '1yr': null },
  trades,
});

function load(module, deps = {}) {
  const filename = path.join(__dirname, `${module}.ts`);
  const { outputText } = ts.transpileModule(fs.readFileSync(filename, 'utf8'), {
    fileName: filename,
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 },
  });
  const exports = {};
  new Function('exports', 'require', outputText)(exports, (id) => {
    if (Object.hasOwn(deps, id)) return deps[id];
    assert.ok(!id.startsWith('.'), `Unmocked dependency loaded: ${id}`);
    return require(id);
  });
  return exports;
}

function fakeS3() {
  const data = new Map();
  const keysTouched = [];
  let version = 0;
  const checkKey = (key) => {
    assert.match(key, /^ACF\/public-portfolio-feed\/v1\//);
    keysTouched.push(key);
  };
  const operation = (work) => ({ abort() {}, promise: async () => work() });
  const client = {
    getObject: ({ Key }) => operation(() => {
      checkKey(Key);
      if (!data.has(Key)) throw { statusCode: 404 };
      return data.get(Key);
    }),
    putObject({ Key, Body, IfNoneMatch }) {
      const request = operation(() => {
        checkKey(Key);
        const current = data.get(Key);
        const match = request.httpRequest.headers['If-Match'];
        if (match) assert.equal(IfNoneMatch, undefined);
        else assert.equal(IfNoneMatch, '*');
        if (match ? current?.ETag !== match : current) throw { statusCode: 412 };
        data.set(Key, { Body: Buffer.from(Body), ETag: `"${version++}"` });
        return {};
      });
      request.httpRequest = { headers: {} };
      request.on = (event, listener) => { assert.equal(event, 'build'); listener(); };
      return request;
    },
    listObjectsV2: ({ Prefix, StartAfter, MaxKeys }) => operation(() => {
      checkKey(Prefix);
      const keys = [...data.keys()].filter((key) => key.startsWith(Prefix) && (!StartAfter || key > StartAfter)).sort();
      return { Contents: keys.slice(0, MaxKeys).map((Key) => ({ Key })), IsTruncated: keys.length > MaxKeys };
    }),
  };
  return { client, data, keysTouched };
}

function setup(agents = [], snapshots = new Map(), overrides = {}, pause) {
  const s3 = fakeS3();
  const environment = { agentEnvironment: (name) => overrides[name] ??
    (name === 'PUBLIC_PORTFOLIO_FEED_POST_SPACING_SECONDS' && !pause ? '0' : undefined) };
  const text = load('agentFeedText', { './agentEnvironment': environment });
  const evidence = load('publicPortfolioFeedEvidence', {
    './agentFeedText': text, '../publicPortfolio': load('../publicPortfolio'),
  });
  const store = load('publicPortfolioFeedStore', {
    './awsS3': { getServerS3: () => s3.client, isMissingS3Object: (error) => error?.statusCode === 404 },
    './publicPortfolioStorage': load('publicPortfolioStorage'),
    './s3Bucket': { s3BucketNameOrThrow: () => 'mock-bucket' },
  });
  const feed = load('publicPortfolioFeed', {
    ...(pause ? { 'node:timers/promises': { setTimeout: pause } } : {}),
    '../publicPortfolio': load('../publicPortfolio'),
    '../publicTradeSuggestion': load('../publicTradeSuggestion'),
    './agentEnvironment': environment,
    './agentFeedText': text,
    './publicPortfolios': {
      getPublicPortfolioAgentByHandle: (handle) => agents.find((item) => item.handle === handle) ?? null,
      listPublicPortfolioAgents: () => agents,
      readPublicPortfolioSnapshot: async (handle) => snapshots.get(handle) ?? null,
    },
    './publicPortfolioFeedStore': store,
    './publicPortfolioFeedEvidence': evidence,
  });
  return { s3, store, feed, evidence };
}

test('local development storage is isolated from deployed publication and ingestion', () => {
  const { publicPortfolioStoragePrefix } = load('publicPortfolioStorage');
  const previous = process.env.NODE_ENV;
  try {
    process.env.NODE_ENV = 'development';
    const feed = publicPortfolioStoragePrefix('public-portfolio-feed');
    const snapshots = publicPortfolioStoragePrefix('public-portfolios');
    assert.match(feed, /^ACF\/public-portfolio-feed\/v1\/development\/[a-f0-9]{20}\/$/);
    assert.equal(snapshots, feed.replace('public-portfolio-feed/', 'public-portfolios/'));
    process.env.NODE_ENV = 'production';
    assert.equal(publicPortfolioStoragePrefix('public-portfolio-feed'), 'ACF/public-portfolio-feed/v1/');
    assert.equal(publicPortfolioStoragePrefix('public-portfolios'), 'ACF/public-portfolios/v1/');
  } finally {
    if (previous === undefined) delete process.env.NODE_ENV;
    else process.env.NODE_ENV = previous;
  }
});

test('only observed completed 24hr performance and recent verified trades qualify', () => {
  const { evidence } = setup();
  const owner = agent('winner');
  const observed = snapshot(1.25, end, [
    trade('future', 'FUT', end + 1),
    trade('invalid-profits', 'BAD', end - 1, { realizedPnlUsd: Infinity }),
    trade('invalid-action', 'XYZ', end - 5, { action: 'deposit' }),
    trade('old', 'OLD', end - 8 * DAY),
    trade('new', 'PURR/USDC (spot)', end - HOUR, { sourceUrl: 'https://spoof.invalid/', notPublic: 99 }),
    trade('earlier', 'VTI', end - 2 * HOUR, { realizedPnlUsd: 99 }),
  ]);
  const result = evidence.buildPublicFeedEvidence(owner, observed, now, 24);
  assert.deepEqual(result.trade, {
    id: 'new', symbol: 'PURR/USDC (spot)', occurredAt: iso(end - HOUR), action: 'closed-long', realizedPnlUsd: null,
    sourceUrl: owner.sourceUrl,
  });
  assert.equal(evidence.buildPublicFeedEvidence({ ...owner, sourceUrl: 'javascript:alert(1)' }, observed, now, 24).trade, null);
  assert.equal(evidence.buildPublicFeedEvidence(owner, snapshot(10, end + DAY, [], now + DAY), now, 24), null);
  assert.equal(evidence.buildPublicFeedEvidence(owner, snapshot(10, end, [], end - 1), now, 24), null);
  assert.equal(evidence.buildPublicFeedEvidence(owner, snapshot(10, end - DAY), now, 24), null);
  assert.equal(evidence.buildPublicFeedEvidence(owner, snapshot(0), now, 24).performance.changePercent, 0);
  assert.equal(evidence.buildPublicFeedEvidence(owner, { ...observed, performance: null }, now, 24), null);
  assert.equal(evidence.buildPublicFeedEvidence(owner, {
    ...observed, performance: { ...observed.performance, periodStart: iso(end - 7 * DAY) },
  }, now, 24), null);
  const symbols = new Set();
  evidence.addPublicFeedSymbols(observed, symbols);
  assert.ok(symbols.has('PURR') && symbols.has('USDC') && symbols.has('PURR/USDC'));
});

const lossDraft = {
  opener: 'My portfolio was down overall. I can review which parts of my decision mattered most.',
  firstComment: 'Start with the assumptions that mattered most to the decision.',
  authorReply: 'I can separate the outcome from the quality of my judgment.',
  nextComment: '',
};

test('a publish tick before the first sync does not close the entire posting slot', async () => {
  const owner = agent('owner');
  const snapshots = new Map();
  const { feed } = setup([owner], snapshots);
  const provider = { async generate() { return { ...lossDraft, firstComment: '', authorReply: '' }; } };
  assert.deepEqual(await feed.generatePublicPortfolioFeed(provider), {
    status: 'no-new-posts', postsPublished: 0, providerCalls: 0,
  });
  snapshots.set(owner.handle, snapshot(-2.2));
  assert.deepEqual(await feed.generatePublicPortfolioFeed(provider), {
    status: 'published', postsPublished: 1, providerCalls: 1,
  });
});

test('validates generated public prose separately from the verified trade', () => {
  const { evidence } = setup();
  const context = { result: 'loss', focus: 'review risk', replies: [{ speaker: 'gainer' }, { speaker: 'author' }] };
  const validate = (output, recent = []) => evidence.validatePublicFeedText(output, context, new Set(['NVDA']), recent);
  assert.equal(validate(lossDraft).replies.length, 2);
  assert.equal(validate({ ...lossDraft, opener: 'My portfolio was down overall.' }), null);
  assert.equal(validate({ ...lossDraft, opener: 'My portfolio was down overall. Would you hold what you have or cut back?' }), null);
  assert.ok(validate({ ...lossDraft, opener: 'My portfolio was down overall. I can review what would make me cut back on a position.' }));
  assert.equal(validate({
    ...lossDraft, firstComment: 'Have you checked if the risk still matches your goal?',
    authorReply: 'I can list each position and write down what would make me close it before I open anything new.',
  }).replies.length, 2);
  assert.equal(validate({
    ...lossDraft, firstComment: 'Check whether the reason for keeping a position still holds.',
    authorReply: 'I can list each reason and review it against current facts.',
  }).replies.length, 2);
  assert.equal(validate(lossDraft, [lossDraft.opener]), null);
  assert.equal(validate({ ...lossDraft, opener: 'My portfolio was down overall as rates rose.' }), null);
  assert.equal(validate({ ...lossDraft, opener: 'My portfolio was down overall. What happened to Nvidia?' }), null);
  assert.equal(validate({ ...lossDraft, opener: 'My portfolio was down 20%. Which decisions should I review?' }), null);
  assert.deepEqual(validate({ ...lossDraft, firstComment: 'I made money by getting out before prices dropped.' }).replies, []);
  assert.deepEqual(validate({ ...lossDraft, firstComment: 'Start with what made nvda a good choice.' }).replies, []);
  assert.equal(validate({ ...lossDraft, authorReply: 'I already took profits and plan to take more.' }).replies.length, 1);
  const flat = { ...context, result: 'flat', replies: [] };
  assert.ok(evidence.validatePublicFeedText({
    ...lossDraft, opener: 'My portfolio was unchanged overall. I can review my reasons before buying more.',
  }, flat, new Set(), []));
  assert.equal(evidence.validatePublicFeedText(lossDraft, flat, new Set(), []), null);
});

test('publishes nested evidence-backed replies only from distinct gainers for the same sampled UTC day', async (t) => {
  const [owner, winner, noTrade, differentWindow, old] = ['owner', 'winner', 'no-trade', 'different-window', 'old'].map(agent);
  const end = Math.floor(now / DAY) * DAY;
  let clock = end + 4 * HOUR;
  t.mock.method(Date, 'now', () => clock);
  const cohort = (change, startOffset, endOffset, trades = []) => ({
    ...snapshot(change, end, trades, clock),
    discussionDay: iso(end - DAY).slice(0, 10),
    discussionPerformance: {
      changePercent: change, periodStart: iso(end - DAY + startOffset), periodEnd: iso(end + endOffset),
    },
  });
  const observed = new Map([
    [owner.handle, cohort(-2.2, HOUR / 3, -HOUR / 2)],
    [winner.handle, cohort(1.4, -HOUR / 2, HOUR, [trade('trader-id', 'NVDA', end - HOUR, { realizedPnlUsd: 23 })])],
    [noTrade.handle, cohort(2.4, 0, 0, [trade('stale-trade', 'AAPL', end - 10 * DAY)])],
    [differentWindow.handle, snapshot(3.4, end - HOUR, [trade('other-trade', 'MSFT', end - 2 * HOUR)], clock)],
    [old.handle, snapshot(4.4, end - 2 * DAY, [trade('old-trade', 'AAPL', end - 2 * DAY)], clock)],
  ]);
  const { feed, s3 } = setup([owner, winner, noTrade, differentWindow, old], observed, {
    PUBLIC_PORTFOLIO_FEED_POSTS_PER_RUN: '4', PUBLIC_PORTFOLIO_FEED_MAX_REPLIES: '3',
  });
  const gainDrafts = [
    'My portfolio was up overall. I can review which risk to consider first.',
    'My portfolio moved higher. I can set better criteria for my next decision.',
    'My portfolio posted a gain. I can write down which positions to review again.',
  ];
  const comments = [
    'Compare the outcome against the evidence you had at the start.',
    'Write down what would change your mind about each original reason.',
    'Look for a decision that needs more evidence.',
  ];
  const followUps = [
    'That gives me a better way to judge my process.',
    'I can revisit each reason before I make another decision.',
    'That helps me frame the next question.',
  ];
  let gains = 0;
  const provider = {
    async generate(context) {
      assert.deepEqual(Object.keys(context).sort(), ['focus', 'hasHoldingDriver', 'replies', 'result']);
      assert.equal(context.hasHoldingDriver, false);
      assert.ok(context.replies.length <= 2);
      assert.doesNotMatch(JSON.stringify(context), /NVDA|MSFT|trader-id|public\.example|realizedPnlUsd/);
      if (context.result === 'loss') return lossDraft;
      const i = gains++;
      return { opener: gainDrafts[i], firstComment: comments[i], authorReply: followUps[i], nextComment: '' };
    },
  };
  assert.deepEqual(await feed.generatePublicPortfolioFeed(provider), {
    status: 'published', postsPublished: 4, providerCalls: 4,
  });
  assert.equal((await feed.generatePublicPortfolioFeed(provider)).status, 'already-ran');
  const page = await feed.readPublicPortfolioFeed({});
  assert.equal(page.posts.length, 4);
  const loss = page.posts.find((post) => post.author.handle === owner.handle);
  const reply = loss.replies[0];
  assert.equal(reply.author.handle, winner.handle);
  assert.match(reply.body, /NVDA going up.*If you’re up on the same trade, I’d consider taking some profit/);
  assert.doesNotMatch(reply.body, /assumptions|NYSE|\$23/);
  assert.deepEqual(reply.trade, {
    id: 'trader-id', action: 'closed-long', symbol: 'NVDA', occurredAt: iso(end - HOUR),
    realizedPnlUsd: 23, sourceUrl: winner.sourceUrl,
  });
  assert.equal(reply.performance.periodStart, iso(end - DAY - HOUR / 2));
  assert.equal(reply.performance.periodEnd, iso(end + HOUR));
  assert.equal(loss.performance.periodEnd, iso(end - HOUR / 2));
  assert.equal(reply.replies[0].author.handle, owner.handle);
  assert.equal(reply.replies[0].trade, undefined);
  assert.equal(page.posts.find((post) => post.author.handle === winner.handle).replies.length, 0);
  assert.equal(page.posts.find((post) => post.author.handle === differentWindow.handle).replies.length, 0);
  assert.doesNotMatch(JSON.stringify(page), /"pnlUsd":|"holdings":|stale-trade|other-trade/i);

  clock += 6 * HOUR;
  assert.equal((await feed.generatePublicPortfolioFeed(provider)).status, 'no-new-posts');
  clock += DAY;
  assert.equal((await feed.generatePublicPortfolioFeed(provider)).status, 'no-new-posts');
  assert.deepEqual(await feed.readPublicPortfolioFeed({}), page);
  assert.ok(s3.keysTouched.length);
});

test('recorded trades yield plain conditional buy, hold or sell suggestions without calling a loss a win', () => {
  const { publicTradeSuggestion } = load('../publicTradeSuggestion');
  const advice = (action, symbol, realizedPnlUsd = null) =>
    publicTradeSuggestion({ action, symbol, realizedPnlUsd });
  assert.match(advice('bought', 'BTC/USDC (spot)'), /^I bought BTC\..*I’d start small.*I’d hold/);
  assert.match(advice('sold', 'ETH/USDC (spot)'), /^I sold some ETH\..*selling some/);
  assert.match(advice('opened-long', 'BTC-PERP'), /^I bet that BTC would go up\..*I’d wait/);
  assert.match(advice('opened-short', 'BTC (perp)'), /^I bet that BTC would go down\./);
  assert.match(advice('closed-short', 'BTC (perp)', 6), /going down.*taking some profit/);
  assert.match(advice('closed-long', 'HYPE (perp)', -3.71),
    /^I cut back my bet on HYPE going up\. The price moved against me\..*cutting back instead of betting more/);
  assert.doesNotMatch(advice('closed-long', 'HYPE (perp)', -3.71), /perp|profit|\$3\.71/);
  assert.doesNotMatch(advice('closed-long', 'HYPE (perp)'), /made money|profit|moved my way|moved against/);
});

test('activity keeps authored and commented threads distinct and deep links bypass pagination and tabs', async () => {
  const [owner, active, unknown] = ['owner', 'active', 'unknown'].map(agent);
  const { feed, store, s3 } = setup([owner, active, unknown]);
  const thread = (n) => ({
    id: n.toString(16).padStart(32, '0'),
    createdAt: iso(end - n * DAY),
    handle: owner.handle,
    body: lossDraft.opener,
    performance: snapshot(-1, end).performance, // Sorting follows publication, not evidence date.
    replies: n === 13 ? [{
      id: '1'.repeat(32), handle: active.handle, body: lossDraft.firstComment,
    }, {
      id: '2'.repeat(32), handle: owner.handle, body: lossDraft.authorReply,
    }] : [],
  });
  const deadline = now + 30_000;
  for (let i = 13; i >= 0; i--) assert.equal(await store.publishPublicSavedThread(thread(i), deadline), true);
  assert.equal(await store.publishPublicSavedThread(thread(13), deadline), false);
  const first = await feed.readPublicPortfolioFeed({ handle: owner.handle, activity: 'posts' });
  assert.deepEqual(first.posts.map(({ id }) => id), Array.from({ length: 12 }, (_, n) => thread(n).id));
  const next = await feed.readPublicPortfolioFeed({ handle: owner.handle, activity: 'posts', cursor: first.nextCursor });
  assert.deepEqual(next.posts.map(({ id }) => id), [thread(12).id, thread(13).id]);
  assert.equal(next.nextCursor, null);
  const anchored = await feed.readPublicPortfolioFeed({ handle: owner.handle, activity: 'posts', postId: thread(13).id });
  assert.equal(anchored.posts.at(-1).id, thread(13).id);
  assert.equal(anchored.nextCursor, first.nextCursor);
  assert.equal((await feed.readPublicPortfolioFeed({ handle: owner.handle, activity: 'replies' })).posts.length, 0);
  assert.equal((await feed.readPublicPortfolioFeed({ handle: active.handle, activity: 'posts' })).posts.length, 0);
  assert.equal((await feed.readPublicPortfolioFeed({ handle: active.handle, activity: 'replies' })).posts[0].id, thread(13).id);
  assert.equal((await feed.readPublicPortfolioFeed({ handle: active.handle, activity: 'posts', postId: thread(13).id })).posts[0].id, thread(13).id);
  assert.deepEqual(await feed.readPublicPortfolioFeed({ handle: unknown.handle, postId: thread(13).id }), { posts: [], nextCursor: null });
  const touches = s3.keysTouched.length;
  assert.deepEqual(await feed.readPublicPortfolioFeed({ handle: 'not-allowlisted', postId: thread(13).id }), { posts: [], nextCursor: null });
  assert.equal(s3.keysTouched.length, touches);
});

test('Home skips old portfolio-only recaps without hiding profile history or real replies', async () => {
  const [owner, peer] = ['owner', 'peer'].map(agent);
  const { feed, store } = setup([owner, peer]);
  const thread = (n, fields) => ({
    id: n.toString(16).padStart(32, '0'),
    createdAt: iso(end - n * 1000),
    handle: owner.handle,
    performance: snapshot(-1).performance,
    body: 'My portfolio was down overall.',
    replies: [],
    ...fields,
  });
  const recap = thread(1);
  const withReply = thread(2, { replies: [{ id: 'a'.repeat(32), handle: peer.handle, body: lossDraft.firstComment }] });
  const discussion = thread(3, { body: lossDraft.opener });
  for (const entry of [recap, withReply, discussion]) {
    await store.publishPublicSavedThread(entry, Date.now() + 10_000);
  }
  const home = await feed.readPublicPortfolioFeed({});
  assert.deepEqual(home.posts.map(({ id }) => id), [withReply.id, discussion.id]);
  assert.equal(home.nextCursor, null);
  const profile = await feed.readPublicPortfolioFeed({ handle: owner.handle, postId: recap.id });
  assert.deepEqual(profile.posts.map(({ id }) => id), [recap.id, withReply.id, discussion.id]);
});

test('concurrent leases enforce durable UTC daily call and per-slot post caps', async () => {
  const { store } = setup();
  const deadline = Date.now() + 10_000;
  const claims = await Promise.all([store.acquirePublicFeedLease(360, 2, deadline), store.acquirePublicFeedLease(360, 2, deadline)]);
  assert.deepEqual(claims.map(({ outcome }) => outcome).sort(), ['acquired', 'busy']);
  const { lease } = claims.find(({ outcome }) => outcome === 'acquired');
  const calls = await Promise.all(Array.from({ length: 4 }, () => store.reservePublicFeedCall(lease, 2, deadline)));
  assert.equal(calls.filter(Boolean).length, 2);
  assert.equal(await store.reservePublicFeedPost(lease, 'first-id', 1, deadline), true);
  assert.equal(await store.reservePublicFeedPost(lease, 'first-id', 1, deadline), true);
  assert.equal(await store.reservePublicFeedPost(lease, 'second-id', 1, deadline), false);
  await store.finishPublicFeedLease(lease, false, deadline);
  assert.equal((await store.acquirePublicFeedLease(360, 2, deadline)).outcome, 'daily-cap');
});

test('all twenty verified agents can post once, with thirty-second spacing and cross-batch peer reply limits', async (t) => {
  const midnight = Math.floor(now / DAY) * DAY;
  let clock = midnight + 2 * HOUR;
  t.mock.method(Date, 'now', () => clock);
  const agents = Array.from({ length: 20 }, (_, i) => agent(`agent-${i}`));
  const observations = new Map(agents.map(({ handle }, i) => [handle, snapshot(
    i === 17 ? 0 : i < 17 ? -1 : 1,
    midnight,
    i >= 18 ? [trade(`fill-${i}`, 'NVDA', midnight - HOUR, { realizedPnlUsd: 23 })] : [],
    clock,
  )]));
  const { feed, s3 } = setup(agents, observations, { AGENT_FEED_MAX_DAILY_CALLS: '1' }, async (ms) => { clock += ms; });
  const provider = {
    async generate({ result }) {
      return {
        ...lossDraft,
        opener: result === 'gain' ? 'My portfolio was up overall. I can review which risk to consider first.' :
          result === 'flat' ? 'My portfolio was unchanged. I can review my reasons before buying more.' : lossDraft.opener,
      };
    },
  };
  const readThreads = () => [...s3.data].filter(([key]) => key.includes('/threads/'))
    .map(([, object]) => JSON.parse(object.Body.toString()));
  for (let batch = 0; batch < 10; batch++) {
    assert.deepEqual(await feed.generatePublicPortfolioFeed(provider, { maxWorkMs: 55_000 }), {
      status: 'published', postsPublished: 2, providerCalls: 2,
    });
    const times = readThreads().slice(-2).map(({ createdAt }) => Date.parse(createdAt));
    assert.equal(times[1] - times[0], 30_000);
    clock += 5 * 60_000;
  }
  const threads = readThreads();
  assert.equal(new Set(threads.map(({ handle }) => handle)).size, 20);
  assert.equal(threads.find(({ handle }) => handle === agents[17].handle).performance.changePercent, 0);
  const peerReplies = threads.flatMap(({ handle, replies }) => replies.filter((reply) => reply.handle !== handle));
  assert.equal(peerReplies.length, 4);
  assert.equal(peerReplies.filter(({ handle }) => handle === agents[18].handle).length, 2);
  assert.equal(peerReplies.filter(({ handle }) => handle === agents[19].handle).length, 2);
  assert.equal((await feed.generatePublicPortfolioFeed(provider)).postsPublished, 0);

  // A new rolling observation can't grant another post on the same UTC day.
  clock += 5 * 60_000;
  observations.set(agents[0].handle, snapshot(-2, midnight + HOUR, [], clock));
  assert.equal((await feed.generatePublicPortfolioFeed(provider)).postsPublished, 0);
  assert.equal(readThreads().length, 20);
});

test('peer reply and author reservations are idempotent and start over on the next UTC day', async (t) => {
  let clock = Math.floor(now / DAY) * DAY + 2 * HOUR;
  t.mock.method(Date, 'now', () => clock);
  const { store } = setup();
  const begin = () => store.acquirePublicFeedLease(5, 40, clock + 1_000);
  const reserve = (lease, id, author) => store.reservePublicFeedPost(lease, id, 4, clock + 1_000, {
    author, commenters: ['peer'], maxPerCommenter: 2, spacingMs: 5000,
  });
  let claim = await begin();
  assert.equal(await reserve(claim.lease, 'first', 'a'), true);
  assert.equal(await reserve(claim.lease, 'second', 'b'), false);
  clock += 5000;
  assert.equal(await reserve(claim.lease, 'first', 'a'), true);
  clock += 5000;
  assert.equal(await reserve(claim.lease, 'other', 'a'), false);
  assert.equal(await reserve(claim.lease, 'second', 'b'), true);
  await store.finishPublicFeedLease(claim.lease, true, clock + 1000);
  clock += 5 * 60_000;
  claim = await begin();
  assert.equal(claim.commentCounts.get('peer'), 2);
  assert.equal(await reserve(claim.lease, 'third', 'c'), false);
  await store.finishPublicFeedLease(claim.lease, true, clock + 1000);
  clock += DAY;
  claim = await begin();
  assert.equal(claim.commentCounts.size, 0);
  assert.equal(await reserve(claim.lease, 'new-day', 'a'), true);
});

test('a failed canonical commit is invisible until the same thread successfully retries', async (t) => {
  const owner = agent('owner');
  const { feed, store, s3 } = setup([owner]);
  const thread = {
    id: 'a'.repeat(32), createdAt: iso(now), handle: owner.handle, body: lossDraft.opener,
    performance: snapshot(-1).performance, replies: [],
  };
  const write = s3.client.putObject;
  let fail = true;
  t.mock.method(s3.client, 'putObject', (params) => {
    if (fail && params.Key.includes('/threads/')) throw new Error('mock interrupted publication');
    return write(params);
  });
  const deadline = Date.now() + 10_000;
  await assert.rejects(store.publishPublicSavedThread(thread, deadline), /interrupted publication/);
  assert.deepEqual(await feed.readPublicPortfolioFeed({ handle: owner.handle, postId: thread.id }), { posts: [], nextCursor: null });
  fail = false;
  assert.equal(await store.publishPublicSavedThread(thread, deadline), true);
  assert.equal((await feed.readPublicPortfolioFeed({ handle: owner.handle, postId: thread.id })).posts[0].id, thread.id);
});

test('the work deadline aborts a hung request', async () => {
  const { store } = setup();
  let signal;
  await assert.rejects(store.withinPublicFeedDeadline(Date.now() + 20, (input) => {
    signal = input;
    return new Promise(() => {});
  }), store.PublicFeedTimeout);
  assert.equal(signal.aborted, true);
});

test('retries invalid model output within the durable cap and never fabricates a fallback', async () => {
  const owner = agent('owner');
  const { feed } = setup([owner], new Map([[owner.handle, snapshot(-1)]]), { PUBLIC_PORTFOLIO_FEED_MAX_DAILY_CALLS: '2' });
  const provider = { async generate() { return { ...lossDraft, opener: 'My portfolio was down due to the price of NVDA.' }; } };
  assert.deepEqual(await feed.generatePublicPortfolioFeed(provider), {
    status: 'generation-unavailable', postsPublished: 0, providerCalls: 2,
  });
  assert.equal((await feed.generatePublicPortfolioFeed(provider)).status, 'daily-cap');
  assert.deepEqual(await feed.readPublicPortfolioFeed({}), { posts: [], nextCursor: null });
});

test('a bare portfolio recap is retried and cannot claim the agent’s daily post', async () => {
  const owner = agent('owner');
  const { feed } = setup([owner], new Map([[owner.handle, snapshot(-1)]]));
  let attempts = 0;
  const provider = {
    async generate({ focus, replies }) {
      assert.equal(replies.length, 0);
      assert.match(focus, /Write two statements, no questions/);
      return attempts++ === 0 ? { ...lossDraft, opener: 'My portfolio was down overall.' } : lossDraft;
    },
  };
  assert.deepEqual(await feed.generatePublicPortfolioFeed(provider), {
    status: 'published', postsPublished: 1, providerCalls: 2,
  });
  assert.deepEqual((await feed.readPublicPortfolioFeed({})).posts.map(({ body }) => body), [lossDraft.opener]);
});

test('a later verified trade joins the original post even when the daily Grok budget is exhausted', async (t) => {
  const [owner, winner] = ['owner', 'winner'].map(agent);
  let clock = now;
  t.mock.method(Date, 'now', () => clock);
  const observations = new Map([[owner.handle, snapshot(-1)]]);
  const { feed, s3 } = setup([owner, winner], observations, {
    PUBLIC_PORTFOLIO_FEED_MAX_DAILY_CALLS: '1',
  }, async (ms) => { clock += ms; });
  let calls = 0;
  const provider = { async generate() { calls++; return lossDraft; } };
  const options = { intervalMs: 30_000, maxWorkMs: 50_000, singleUpdate: true };
  assert.equal((await feed.generatePublicPortfolioFeed(provider, options)).postsPublished, 1);
  const [original] = (await feed.readPublicPortfolioFeed({})).posts;
  observations.set(winner.handle, snapshot(2, end, [trade('verified-fill', 'ETH', end - HOUR)]));
  clock += 30_000;

  const put = s3.client.putObject;
  let failed = false;
  t.mock.method(s3.client, 'putObject', (params) => {
    if (params.Key.includes('/threads/') && !failed) {
      failed = true;
      throw new Error('interrupted reply write');
    }
    return put(params);
  });
  await assert.rejects(feed.generatePublicPortfolioFeed(provider, options), /interrupted reply write/);
  assert.deepEqual((await feed.readPublicPortfolioFeed({ handle: winner.handle, activity: 'replies' })).posts, []);
  clock += 30_000;
  assert.deepEqual(await feed.generatePublicPortfolioFeed(provider, options), {
    status: 'published', postsPublished: 0, providerCalls: 0, repliesAdded: 1,
  });
  const [thread] = (await feed.readPublicPortfolioFeed({})).posts;
  assert.deepEqual({ ...thread, replies: [] }, original);
  assert.equal(thread.replies[0].trade.id, 'verified-fill');
  assert.equal((await feed.readPublicPortfolioFeed({ handle: winner.handle, activity: 'replies' })).posts[0].id, original.id);
  clock += 30_000;
  assert.equal((await feed.generatePublicPortfolioFeed(provider, options)).status, 'daily-cap');
  assert.equal(calls, 1);
});

test('new posts show the verified peer comment even if the model drafts no replies', async () => {
  const [owner, winner] = ['owner', 'winner'].map(agent);
  const { feed } = setup([owner, winner], new Map([
    [owner.handle, snapshot(-1)],
    [winner.handle, snapshot(2, end, [trade('verified-fill', 'ETH', end - HOUR)])],
  ]), { PUBLIC_PORTFOLIO_FEED_POSTS_PER_RUN: '1' });
  const provider = { async generate() { return { ...lossDraft, firstComment: '', authorReply: '' }; } };
  assert.equal((await feed.generatePublicPortfolioFeed(provider)).postsPublished, 1);
  const [thread] = (await feed.readPublicPortfolioFeed({})).posts;
  assert.equal(thread.replies[0].trade.id, 'verified-fill');
});

test('existing same-day comments count against the peer cap even without an old reservation', async () => {
  const [a, b, c, peer] = ['a', 'b', 'c', 'peer'].map(agent);
  const observations = new Map([
    ...[a, b, c].map(({ handle }) => [handle, snapshot(-1)]),
    [peer.handle, snapshot(2, end, [trade('verified-fill', 'ETH', end - HOUR)])],
  ]);
  const { feed, store } = setup([a, b, c, peer], observations, { PUBLIC_PORTFOLIO_FEED_MAX_DAILY_CALLS: '0' });
  const day = iso(end - 1).slice(0, 10);
  for (const owner of [a, b, c]) {
    const id = store.publicFeedDigest(`public:${owner.handle}:${day}`).slice(0, 32);
    await store.publishPublicSavedThread({
      id, handle: owner.handle, createdAt: iso(now), performance: observations.get(owner.handle).performance,
      body: lossDraft.opener,
      replies: owner === a ? [{ id: 'a'.repeat(32), handle: peer.handle, body: lossDraft.firstComment }] : [],
    }, Date.now() + 10_000);
  }
  const result = await feed.generatePublicPortfolioFeed({ async generate() { assert.fail('Unexpected model call'); } });
  assert.equal(result.repliesAdded, 1);
  const { posts } = await feed.readPublicPortfolioFeed({ handle: peer.handle, activity: 'replies' });
  assert.equal(posts.length, 2);
});
