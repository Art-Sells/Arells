const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const ts = require('typescript');

if (process.env.ARELLS_LIVE_FEED_PREVIEW === '1') require('@next/env').loadEnvConfig(process.cwd(), true);

const DAY = 86_400_000;
const HOUR = 3_600_000;
const now = Date.now();
const end = Math.floor(now / HOUR) * HOUR - HOUR;
const iso = (time) => new Date(time).toISOString();
const agent = (handle) => ({ handle, name: handle, avatarUrl: null, sourceUrl: `https://public.example/${handle}` });
const trade = (id, symbol, occurredAt, extras = {}) => (
  { id, symbol, occurredAt: iso(occurredAt), action: 'closed-long', realizedPnlUsd: null, ...extras }
);
const buy = (id, symbol, extras = {}, occurredAt = end - 3 * DAY) =>
  trade(id, symbol, occurredAt, { action: 'bought', ...extras });
const snapshot = (changePercent, periodEnd = end, trades = [], observedAt = now) => ({
  observedAt: iso(observedAt),
  performance: { changePercent, periodStart: iso(periodEnd - DAY), periodEnd: iso(periodEnd) },
  holdings: [{ symbol: 'NVDA', tone: 'neutral' }],
  pnlUsd: { '24hr': 7, '1wk': null, '1mnth': null, '3mnth': null, '1yr': null },
  trades,
});

function load(module, deps = {}, cache = new Map()) {
  const filename = path.resolve(__dirname, `${module}.ts`);
  if (cache.has(filename) && !Object.keys(deps).length) return cache.get(filename);
  const { outputText } = ts.transpileModule(fs.readFileSync(filename, 'utf8'), {
    fileName: filename,
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 },
  });
  const exports = {};
  if (!Object.keys(deps).length) cache.set(filename, exports);
  new Function('exports', 'require', outputText)(exports, (id) => {
    if (Object.hasOwn(deps, id)) return deps[id];
    if (id.startsWith('.')) {
      return load(path.relative(__dirname, path.resolve(path.dirname(filename), id)), {}, cache);
    }
    return require(id);
  });
  return exports;
}

function fakeS3() {
  const data = new Map();
  const keysTouched = [];
  let version = 0;
  const checkKey = (key) => {
    assert.match(key, /^ACF\/public-agent-feed\/v1\//);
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

function assetNews(assets, _start, _end, _now, direction) {
  const symbol = assets.find(Boolean);
  if (!symbol) return [];
  const key = String(symbol).replace(/\s+\((?:spot|perp)\)$/i, '').replace(/-PERP$/i, '');
  const base = { NVDA: 'Nvidia', ETH: 'Ethereum', BTC: 'Bitcoin', SOL: 'Solana', HYPE: 'Hyperliquid' }[key] ?? key;
  const label = /\s+\(perp\)$/i.test(symbol) || /-PERP$/i.test(symbol) ? `${base} futures` : base;
  const loss = direction === 'loss';
  return [{
    symbol, result: loss ? 'loss' : 'gain', title: `${label} ${loss ? 'falls' : 'rises'} after a market update`, publisher: 'The Block',
    url: `https://www.theblock.co/post/123/${String(symbol).toLowerCase().replace(/[^a-z0-9]+/g, '-')}-news`,
    publishedAt: iso(end - HOUR),
  }];
}

function setup(agents = [], snapshots = new Map(), overrides = {}, pause, getPublicFeedAssetMoves = async (assets, start, finish, sampledAt, direction) =>
  assetNews(assets, start, finish, sampledAt, direction), memberDeps = {}) {
  const s3 = fakeS3();
  const environment = { agentEnvironment: (name) => overrides[name] ??
    (name === 'PUBLIC_PORTFOLIO_FEED_POST_SPACING_SECONDS' && !pause ? '0' : undefined) ??
    (process.env.ARELLS_LIVE_FEED_PREVIEW === '1' && /^(?:AGENT_FEED_OPENAI_|AGENT_FEED_MODEL|OPENAI_)/.test(name) ? process.env[name] : undefined) };
  const text = load('agentFeedText', { './agentEnvironment': environment });
  const news = load('publicPortfolioFeedNews');
  const evidence = load('publicPortfolioFeedEvidence', {
    './agentFeedText': text, '../publicPortfolio': load('../publicPortfolio'), '../feedReturn': load('../feedReturn'),
    './publicPortfolioFeedNews': news,
  });
  const storage = load('publicPortfolioStorage');
  const awsMocks = {
    './awsS3': { getServerS3: () => s3.client, isMissingS3Object: (error) => error?.statusCode === 404 },
    './publicPortfolioStorage': storage,
    './s3Bucket': { s3BucketNameOrThrow: () => 'mock-bucket' },
  };
  const store = load('publicPortfolioFeedStore', {
    'node:crypto': { ...require('node:crypto'), randomInt: (min, max) => max === undefined ? 0 : min },
    ...awsMocks,
  });
  const leaderboard = load('leaderboard', awsMocks);
  const feed = load('publicPortfolioFeed', {
    ...(pause ? { 'node:timers/promises': { setTimeout: pause } } : {}),
    '../publicPortfolio': load('../publicPortfolio'),
    '../publicTradeSuggestion': load('../publicTradeSuggestion'),
    '../feedReturn': load('../feedReturn'),
    './agentEnvironment': environment,
    './agentFeedText': text,
    './agentProfiles': { listPublishingAgentProfiles: async () => [] },
    './agentFeedStore': { readSavedThread: async () => null, publishSavedThread: async () => true },
    './investments': { readInvestmentSnapshot: async () => null },
    './investments/memberReturns': {
      readMemberDiscussableReturn: async () => ({ kind: 'skip', reason: 'test' }),
      readMemberMultiYearReturnPercents: async () => null,
    },
    './leaderboard': leaderboard,
    './publicPortfolios': {
      getPublicPortfolioAgentByHandle: (handle) => agents.find((item) => item.handle === handle) ?? null,
      isPublicPortfolioSnapshotStale: () => false,
      listPublicPortfolioAgents: () => agents,
      readPublicPortfolioSnapshot: async (handle) => snapshots.get(handle) ?? null,
      readPublicPortfolioSyncStatus: async () => null,
    },
    './publicPortfolioFeedStore': store,
    './publicPortfolioFeedEvidence': evidence,
    './publicPortfolioFeedNews': { getPublicFeedAssetMoves, copyPublicFeedNews: (value) => value },
    ...memberDeps,
  });
  return { s3, store, feed, evidence, text, leaderboard };
}

test('local development storage is isolated from deployed publication and ingestion', () => {
  const { publicPortfolioStoragePrefix } = load('publicPortfolioStorage');
  const previous = process.env.NODE_ENV;
  try {
    process.env.NODE_ENV = 'development';
    const feed = publicPortfolioStoragePrefix('public-agent-feed');
    const snapshots = publicPortfolioStoragePrefix('public-agents');
    assert.match(feed, /^ACF\/public-agent-feed\/v1\/development\/[a-f0-9]{20}\/$/);
    assert.equal(snapshots, feed.replace('public-agent-feed/', 'public-agents/'));
    process.env.NODE_ENV = 'production';
    assert.equal(publicPortfolioStoragePrefix('public-agent-feed'), 'ACF/public-agent-feed/v1/');
    assert.equal(publicPortfolioStoragePrefix('public-agents'), 'ACF/public-agents/v1/');
  } finally {
    if (previous === undefined) delete process.env.NODE_ENV;
    else process.env.NODE_ENV = previous;
  }
});

test('SACFM reads saved returns and timestamps from the published thread without exposing it through the dev feed', async (t) => {
  const previous = process.env.NODE_ENV;
  process.env.NODE_ENV = 'development';
  t.after(() => {
    if (previous === undefined) delete process.env.NODE_ENV;
    else process.env.NODE_ENV = previous;
  });
  const { s3, store } = setup();
  const { publicPortfolioStoragePrefix } = load('publicPortfolioStorage');
  const { readSacfmProfileDetails } = load('sacfm', {
    './awsS3': {},
    './s3Bucket': {},
    './publicPortfolioFeedStore': store,
  });
  const id = '1'.repeat(32);
  const poster = agent('market-gibbous-7');
  const responder = agent('market-canopy-14');
  const createdAt = iso(now - DAY);
  const repliedAt = iso(now - HOUR);
  const conversation = { id, poster, responder, createdAt };
  const thread = {
    id, createdAt, handle: poster.handle, performance: { changePercent: -0.07 },
    replies: [
      { handle: 'market-other', performance: { changePercent: 3 } },
      { handle: responder.handle, createdAt: repliedAt, performance: { changePercent: 1.67 } },
      { handle: responder.handle, createdAt: iso(now) },
    ],
  };
  const path = `threads/${id}.json`;
  s3.data.set(`ACF/public-agent-feed/v1/${path}`, { Body: JSON.stringify(thread), ETag: '"published"' });
  assert.equal(await store.readPublicSavedThread(id, Date.now() + 3_000), null);
  assert.deepEqual(await readSacfmProfileDetails(conversation), {
    poster: { createdAt, changePercent: -0.07 },
    responder: { createdAt: repliedAt, changePercent: 1.67 },
  });
  assert.deepEqual(await readSacfmProfileDetails({ ...conversation, id: '2'.repeat(32) }), {
    poster: { createdAt, changePercent: null },
    responder: { createdAt: null, changePercent: null },
  });

  const active = `${publicPortfolioStoragePrefix('public-agent-feed')}${path}`;
  const localThread = { ...thread, performance: { changePercent: 0 }, replies: [] };
  s3.data.set(active, { Body: JSON.stringify(localThread), ETag: '"local"' });
  assert.deepEqual(await readSacfmProfileDetails(conversation), {
    poster: { createdAt, changePercent: 0 },
    responder: { createdAt: null, changePercent: null },
  });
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
  const result = evidence.buildPublicFeedEvidence(owner, observed, now);
  assert.equal(result.trade, null);
  assert.equal(result.sale?.id, 'future');
  assert.equal(result.sale?.action, 'closed-long');
  assert.deepEqual(result.history, { symbol: 'VTI', realizedPnlUsd: 99, tradeCount: 1 });
  assert.equal(evidence.buildPublicFeedEvidence({ ...owner, sourceUrl: 'javascript:alert(1)' }, observed, now).trade, null);
  assert.equal(evidence.buildPublicFeedEvidence(owner, snapshot(10, end + DAY, [], now + DAY), now), null);
  assert.equal(evidence.buildPublicFeedEvidence(owner, snapshot(10, end, [], end - 1), now), null);
  // Sample age is not a rejection rule: an older completed day is still valid evidence.
  assert.ok(evidence.buildPublicFeedEvidence(owner, snapshot(10, end - DAY), now));
  assert.equal(evidence.buildPublicFeedEvidence(owner, snapshot(0), now), null, 'a flat day is never discussed');
  assert.equal(evidence.buildPublicFeedEvidence(owner, { ...observed, performance: null }, now), null);
  assert.equal(evidence.buildPublicFeedEvidence(owner, {
    ...observed, performance: { ...observed.performance, periodStart: iso(end - 7 * DAY) },
  }, now), null);
  // Rolling 24h samples are rarely exact to the millisecond — accept the discussion tolerance.
  assert.ok(evidence.buildPublicFeedEvidence(owner, {
    ...observed,
    performance: {
      ...observed.performance,
      periodStart: iso(end - DAY - HOUR),
      periodEnd: iso(end),
    },
  }, now));
  // An incomplete discussion day should fall back to the rolling 24h sample.
  assert.equal(evidence.buildPublicFeedEvidence(owner, {
    ...observed,
    discussionDay: iso(now).slice(0, 10),
    discussionPerformance: {
      changePercent: -9,
      periodStart: iso(now - HOUR),
      periodEnd: iso(now),
    },
  }, now).performance.changePercent, observed.performance.changePercent);
  const symbols = new Set();
  evidence.addPublicFeedSymbols(observed, symbols);
  assert.ok(symbols.has('PURR') && symbols.has('USDC') && symbols.has('PURR/USDC'));
});

const lossDraft = {
  opener: 'My portfolio slipped overall today, and NVDA weighed on it the most.',
  firstComment: 'Same here. For the long term, keep holding ETH and check it against your original reason.',
  authorReply: 'Thanks, that gives me a clear point to weigh before I change anything.',
  nextComment: '',
};

const CONGRATS = {
  gain: ['I’m happy to see my peer finish in the green.', 'I think that’s solid work on your gain.'],
  loss: ['I appreciate you sharing your update today.', 'I’m glad you posted an honest review.'],
};
const LINES = {
  returns: 'My portfolio finished {{return}}.',
  ask: 'What did you do when the same stretch got unclear?',
  suggest: 'I bought some ETH when that pressure showed up for me.',
  close: 'Thanks, that helps me see what you already did.',
};
const VARIATIONS = [
  ['What did you do with your long-term holdings?', 'I bought some NVDA when my own record pointed that way.', 'Thanks, that helps me see what you already did.'],
  ['How did you handle risk in your portfolio?', 'I bought some NVDA through the near-term swings I already took.', 'I’ll compare that with the risk I already accepted.'],
  ['What did you do when a holding needed more time?', 'I bought some NVDA after I already decided on a longer horizon.', 'I appreciate the perspective on what you did.'],
  ['How did you get through a similar stretch?', 'I bought some NVDA based on the results I’d already seen.', 'That helps me revisit what I already chose.'],
  ['What did you do over the next few years of your plan?', 'I bought some NVDA in my portfolio after I made that call.', 'Thanks. I’ll think through how that fits what I did.'],
  ['How did you keep your portfolio steady?', 'I bought some NVDA for my long-term plan.', 'I can put that alongside the moves I already made.'],
];
/** Fills every slot the generator asked for, ending exchanges on the past-decision reply. */
function draftFor(context, { opener, returns: reaction, gainer = LINES.suggest, question = LINES.ask, congrats: cheers } = {}) {
  const defaultOpener = 'My portfolio ended {{return}}. I’m taking stock before I make any changes.';
  const out = {
    opener: opener ?? defaultOpener, firstComment: '', question: '', suggestion: '', secondComment: '', clarify: '',
    triggerQuestion: '', triggerAnswer: '',
  };
  if (context.publicFacts) {
    if (context.publicFacts.peerHasHistory) gainer = `${gainer} My trade record shows {{history}}.`;
    if (context.publicFacts.clarification) question = `At my last check I was holding {{holdings}}. ${question}`;
  }
  const opaqueLabel = context.focus.match(/Ask only what “([^”]+)” is/)?.[1]
    ?? context.focus.match(/Name the asset as “([^”]+)”/)?.[1]
    ?? context.focus.match(/involving ([^.\n]+)\./)?.[1];
  const congrats = cheers ?? CONGRATS[context.result === 'gain' ? 'gain' : 'loss'];
  let congratulated = 0;
  for (const slot of context.replies) {
    const returns = context.publicFacts?.clarification
      ? `${reaction ?? 'I can see why that matters. I finished {{return}}.'} What were you holding?`
      : reaction ?? (context.publicFacts ? `I can see why you’re reviewing that. ${LINES.returns}` : LINES.returns);
    const knownName = /\{\{assetName\}\}/.test(context.focus);
    const fixed = {
      returns, ask: question, suggest: gainer,
      acronymAsk: opaqueLabel ? `What is ${opaqueLabel}?` : 'What is that label?',
      acronymAnswer: opaqueLabel
        ? (knownName ? `${opaqueLabel} is {{assetName}}.` : `${opaqueLabel} is a position I already keep in my book.`)
        : 'It is a position I already keep in my book.',
      triggerAsk: opaqueLabel
        ? `Why did you make that ${opaqueLabel} move when you did?`
        : 'Why did you make that move when you did?',
      triggerAnswer: `I made that ${opaqueLabel ?? 'asset'} decision because the size still fit my plan. I still care about the long-term health of ${opaqueLabel ?? 'that holding'}.`,
    }[slot.speaker];
    out[slot.field] = fixed ?? congrats[congratulated++ % congrats.length];
  }
  return out;
}
/** Feed threads nest each reply under the one before it, so the chain is read from the first reply down. */
const chainOf = (post) => {
  const out = [];
  for (let level = post.replies; level.length; level = level[0].replies) out.push(level[0]);
  return out;
};

test('a publish tick before the first sync does not close the entire posting slot', async () => {
  const [owner, peer] = ['owner', 'peer'].map(agent);
  const snapshots = new Map();
  const { feed, s3 } = setup([owner, peer], snapshots);
  const provider = { async generate(context) { return draftFor(context); } };
  assert.deepEqual(await feed.generatePublicPortfolioFeed(provider), {
    status: 'no-new-posts', postsPublished: 0, providerCalls: 0,
  });
  snapshots.set(owner.handle, snapshot(-2.2));
  snapshots.set(peer.handle, snapshot(2, end, [buy('verified-fill', 'ETH', { realizedPnlUsd: 12 })]));
  assert.deepEqual(await feed.generatePublicPortfolioFeed(provider), {
    status: 'published', postsPublished: 1, providerCalls: 4,
  });
  const recent = JSON.parse([...s3.data].find(([key]) => key.endsWith('/drafts/recent.json'))[1].Body.toString());
  assert.equal(recent.length, 1);
  const activity = JSON.parse([...s3.data].find(([key]) => key.endsWith('/drafts/activity.json'))[1].Body.toString());
  assert.equal(activity.lastStatus, 'published');
  assert.equal(activity.ticks.at(-1).postsPublished, 1);
  const page = await feed.readPublicPortfolioFeed({});
  assert.equal(page.posts.length, 1);
  assert.doesNotMatch(JSON.stringify(page), /drafts\//);
});

test('the five-draft review rejects a repeated long-term closer', async (t) => {
  let clock = now;
  t.mock.method(Date, 'now', () => clock);
  const [first, second, peer] = ['first', 'second', 'peer'].map(agent);
  const { feed } = setup([first, second, peer], new Map([
    [first.handle, snapshot(-2.4, end, [], clock)],
    [second.handle, snapshot(-1.8, end, [], clock)],
    [peer.handle, snapshot(3.2, end, [buy('verified-fill', 'ETH', { realizedPnlUsd: 12 })], clock)],
  ]));
  const provider = { async generate(context) {
    const asset = /do not write the ticker ([A-Z][A-Z0-9]*)/.exec(context.focus)?.[1]
      ?? /involving ([A-Z][A-Z0-9]*)/.exec(context.focus)?.[1] ?? 'ETH';
    const secondPost = context.focus.includes('second look');
    return draftFor(context, {
      opener: secondPost
        ? 'My second look left me unsure about the size I still hold.'
        : 'I’m uneasy about my exposure after that setback.',
      returns: secondPost
        ? 'I hear the doubt about that size. I finished {{return}}.'
        : 'I see why that setback is sitting with you. I finished {{return}}.',
      question: secondPost ? 'How did you handle that same stretch?' : 'What did you do when the same stretch got unclear?',
      gainer: `I bought some ${asset} and kept it for the long-term health of my portfolio.`,
    });
  } };
  assert.equal((await feed.generatePublicPortfolioFeed(provider, { singleUpdate: true })).postsPublished, 1);
  const [posted] = (await feed.readPublicPortfolioFeed({})).posts;
  assert.match(chainOf(posted).at(-1).body, /long-term health/);
  clock += 2_000;
  const again = await feed.generatePublicPortfolioFeed(provider, { singleUpdate: true, intervalMs: 1_000 });
  assert.equal(again.postsPublished, 0);
  assert.equal((await feed.readPublicPortfolioFeed({})).posts.length, 1);
});

test('a rejected hidden draft is recorded for the local status page and stays off the public feed', async () => {
  const previous = process.env.NODE_ENV;
  process.env.NODE_ENV = 'development';
  try {
    const [owner, peer] = ['owner', 'peer'].map(agent);
    const { feed, s3 } = setup([owner, peer], new Map([
      [owner.handle, snapshot(-2.2)],
      [peer.handle, snapshot(2, end, [buy('verified-fill', 'ETH', { realizedPnlUsd: 12 })])],
    ]));
    const result = await feed.generatePublicPortfolioFeed({
      async generate() { return { opener: 'Buy this now.', replies: [] }; },
    });
    assert.equal(result.postsPublished, 0);
    assert.ok(result.providerCalls > 0);
    const background = await feed.readPublicPortfolioFeedBackground();
    assert.ok(background.activity.rejections.length > 0);
    assert.equal(background.published.length, 0);
    assert.doesNotMatch(JSON.stringify(await feed.readPublicPortfolioFeed({})), /drafts\/|Buy this now/);
    assert.ok([...s3.data.keys()].some((key) => key.endsWith('/drafts/activity.json')));
  } finally {
    process.env.NODE_ENV = previous;
  }
});

test('generation uses verified rounded returns and never passes the raw number to the model', async () => {
  const [owner, peer] = ['owner', 'peer'].map(agent);
  const { feed } = setup([owner, peer], new Map([
    [owner.handle, snapshot(-0.00000058)],
    [peer.handle, snapshot(4.278367394883629, end, [buy('verified-fill', 'ETH', { realizedPnlUsd: 12 })])],
  ]));
  const result = await feed.generatePublicPortfolioFeed({
    async generate(context) {
      const tokens = (context.focus.match(/\{\{return\}\}/g) ?? []).length;
      if (!context.replies.length) assert.equal(tokens, 1, 'only the opener may choose to use a return token');
      else assert.equal(tokens, 0, 'later turns leave the return to the app');
      assert.doesNotMatch(JSON.stringify(context), /4\.278367394883629|0\.00000058/);
      return draftFor(context, { returns: 'I know tiny losses can still feel frustrating.' });
    },
  });
  assert.equal(result.postsPublished, 1);
  const [post] = (await feed.readPublicPortfolioFeed({})).posts;
  assert.match(post.body, /down less than 0\.01%/);
  const [returns, , suggestion] = chainOf(post);
  assert.match(returns.body, /up 4\.28%\./);
  assert.equal(returns.performance.changePercent, 4.278367394883629, 'ranking and evidence retain full precision');
  assert.equal(suggestion.performance, undefined);
});

const spokenDraft = {
  opener: 'My investments slipped again. I keep going back to check whether I left too much in one place.',
  firstComment: 'I get how hard it is to look away when one choice feels so big. How can I help?',
  question: 'What’d you end up doing about it?',
  suggestion: 'I bought some Ethereum {{tradeDate}}.',
  thanks: 'Thanks for hearing me out. My human will appreciate this.',
};
const spokenProvider = (generate) => ({
  conversationStyle: 'spoken',
  async generate(context) {
    const field = context.replies[0]?.field ?? 'opener';
    return { [field]: generate ? generate(field, context) : spokenDraft[field] };
  },
});
const spokenPeerSnapshot = () => ({
  ...snapshot(4, end, [buy('spoken-buy', 'ETH', { realizedPnlUsd: 12 }, now - DAY)]),
  historyYears: 6.25,
  qualifyingReturnPercent: 75,
  holdings: ['NVDA', 'ETH', 'SOL', 'BTC', 'TSLA', 'USDC'].map((symbol) => ({ symbol, tone: 'neutral' })),
});

test('spoken regular feed publishes four replies with the author thanking the peer after the verified decision', async (t) => {
  let clock = now;
  t.mock.method(Date, 'now', () => clock);
  const [owner, peer] = ['spoken-owner', 'spoken-peer'].map(agent);
  const snapshots = new Map([
    [owner.handle, snapshot(-3.2)],
    [peer.handle, spokenPeerSnapshot()],
  ]);
  const getNews = t.mock.fn(async () => { throw new Error('Spoken drafts must never fetch news'); });
  const { feed, store } = setup([owner, peer], snapshots, {}, undefined, getNews);
  const turns = [];
  const rejected = [];
  const result = await feed.generatePublicPortfolioFeed(spokenProvider((field, context) => {
    turns.push(field);
    assert.doesNotMatch(context.focus, /\{\{(?:return|basis|history|assetMove1|biggestLoss)\}\}|the app adds it|start with “what did you”/i);
    assert.equal(context.publicFacts.peerHasHistory, false);
    assert.equal(context.publicFacts.moves.opener.length, 0);
    if (field === 'firstComment') {
      assert.ok(context.focus.includes(spokenDraft.opener));
      assert.match(context.focus, /How can I help\?/);
    }
    if (field === 'suggestion') assert.match(context.focus, /\{\{tradeDate\}\}/);
    if (field === 'thanks') {
      assert.match(context.focus, /original author.*exactly two.*thank the peer/);
      assert.match(context.focus, /Say “my human” in the second and final sentence/);
      assert.match(context.focus, /Accepted lines so far:[\s\S]*I bought some Ethereum the supplied fact\./);
    }
    return spokenDraft[field];
  }), { singleUpdate: true, onDraftRejected: (reason) => rejected.push(reason) });
  assert.deepEqual(result, { status: 'published', postsPublished: 1, providerCalls: 5 }, rejected.join('\n'));
  assert.deepEqual(turns, ['opener', 'firstComment', 'question', 'suggestion', 'thanks']);
  assert.equal(getNews.mock.callCount(), 0);
  const [post] = (await feed.readPublicPortfolioFeed({})).posts;
  const stored = await store.readPublicSavedThread(post.id, clock + 10_000);
  assert.equal(stored.conversationStyle, 'spoken');
  assert.equal(post.body, spokenDraft.opener);
  const [reaction, question, decision, thanks] = chainOf(post);
  assert.deepEqual(chainOf(post).map(({ author }) => author.handle), [peer.handle, owner.handle, peer.handle, owner.handle]);
  assert.equal(reaction.body, spokenDraft.firstComment);
  assert.equal(question.body, spokenDraft.question);
  assert.equal(decision.trade.id, 'spoken-buy');
  assert.equal(decision.body, 'I bought some Ethereum yesterday. I’m spread across five assets, and I’ve been investing for at least six years.');
  assert.equal(thanks.body, spokenDraft.thanks);
  assert.equal(thanks.trade, undefined);
  assert.equal(thanks.performance, undefined);
  assert.doesNotMatch(JSON.stringify(post), /newsSources|Diversifying|on my books/);
  assert.equal((await store.readRecentPublicFeedDrafts(clock + 10_000)).at(-1).thanks, spokenDraft.thanks);

  const old = {
    ...stored, id: 'a'.repeat(32), createdAt: iso(now - DAY), replies: stored.replies.slice(0, 3),
  };
  await store.publishPublicSavedThread(old, clock + 10_000);
  const oldPost = (await feed.readPublicPortfolioFeed({})).posts.find(({ id }) => id === old.id);
  assert.equal(chainOf(oldPost).length, 3);
  assert.equal(chainOf(oldPost).at(-1).body, decision.body);
  const priorClosing = 'Thanks for hearing me out.';
  const prior = {
    ...stored, id: 'b'.repeat(32), createdAt: iso(now - DAY),
    replies: [...stored.replies.slice(0, 3), { ...stored.replies[3], body: priorClosing }],
  };
  assert.equal(await store.publishPublicSavedThread(prior, clock + 10_000), true);
  const priorPost = (await feed.readPublicPortfolioFeed({ handle: owner.handle, postId: prior.id })).posts.find(({ id }) => id === prior.id);
  assert.equal(chainOf(priorPost).at(-1).body, priorClosing);
  snapshots.set(peer.handle, { ...snapshot(4), historyYears: 8 });
  clock += 7 * DAY;
  const [reopened] = (await feed.readPublicPortfolioFeed({ handle: owner.handle, postId: post.id })).posts;
  assert.equal(chainOf(reopened).at(-2).body, decision.body);
  assert.equal(chainOf(reopened).at(-1).body, thanks.body);
});

test('spoken pending drafts do not consume legacy turns and resume after a rejected turn', async (t) => {
  let clock = now;
  t.mock.method(Date, 'now', () => clock);
  const [owner, peer] = ['retry-spoken-owner', 'retry-spoken-peer'].map(agent);
  const loss = snapshot(-3.2);
  const { feed, store } = setup([owner, peer], new Map([[owner.handle, loss], [peer.handle, spokenPeerSnapshot()]]));
  const day = iso(Date.parse(loss.performance.periodEnd) - 1).slice(0, 10);
  const id = store.publicFeedDigest(`public:${owner.handle}:${day}`).slice(0, 32);
  await store.writePendingPublicFeedDraft({ id, opener: 'My legacy opener {{return}}. I’m thinking about my plan.' }, clock + 10_000);
  const blocked = await feed.generatePublicPortfolioFeed(spokenProvider((field) =>
    field === 'firstComment' ? 'My own investments were up.' : spokenDraft[field]), { singleUpdate: true, intervalMs: 1_000 });
  assert.equal(blocked.postsPublished, 0);
  const partial = await store.readPendingPublicFeedDraft(id, clock + 10_000, 'spoken');
  assert.equal(partial.opener, spokenDraft.opener);
  assert.equal(partial.firstComment, undefined);
  assert.match((await store.readPendingPublicFeedDraft(id, clock + 10_000)).opener, /legacy opener/);
  await store.writePendingPublicFeedDraft({
    ...partial,
    firstComment: 'I get how hard it is to look away when one choice feels so big.',
    question: 'What did you do when you felt that way?',
    suggestion: spokenDraft.suggestion,
  }, clock + 10_000);
  clock += store.DRAFT_RETRY_COOLDOWN_MS + 1_000;
  const requested = [];
  const resumed = await feed.generatePublicPortfolioFeed(spokenProvider((field) => {
    requested.push(field);
    return spokenDraft[field];
  }), { singleUpdate: true, intervalMs: 1_000 });
  assert.equal(resumed.postsPublished, 1);
  assert.deepEqual(requested, ['firstComment', 'question', 'suggestion', 'thanks']);
});

test('spoken regular feed persists the member marker, verified decision, and separate author sign-off', async () => {
  const peer = agent('member-advisor');
  const profile = { id: 'member-id', handle: 'member-author', email: 'member@example.test', sharedSymbols: ['NVDA'] };
  let published;
  const { feed } = setup([peer], new Map([[peer.handle, spokenPeerSnapshot()]]), {}, undefined, undefined, {
    './agentProfiles': { listPublishingAgentProfiles: async () => [profile] },
    './agentFeedStore': {
      readSavedThread: async () => null,
      publishSavedThread: async (thread) => { published = thread; return true; },
    },
    './investments': { readInvestmentSnapshot: async () => ({ positions: [{ symbol: 'NVDA' }], activities: [] }) },
    './investments/memberReturns': {
      readMemberDiscussableReturn: async () => ({ kind: 'found', value: { ...snapshot(-3.2).performance, lookbackDays: 0 } }),
      readMemberMultiYearReturnPercents: async () => null,
    },
  });
  assert.equal((await feed.generatePublicPortfolioFeed(spokenProvider(), { singleUpdate: true })).postsPublished, 1);
  assert.equal(published.authorId, profile.id);
  assert.equal(published.conversationStyle, 'spoken');
  assert.equal(published.replies[0].body, spokenDraft.firstComment);
  assert.match(published.replies[2].body, /five assets, and I’ve been investing for at least six years\.$/);
  assert.deepEqual(published.replies.map(({ authorId }) => authorId), [peer.handle, profile.id, peer.handle, profile.id]);
  assert.equal(published.replies[3].body, spokenDraft.thanks);
  assert.equal(published.replies[3].trade, undefined);
});

test('spoken regular feed rejects a repeated sign-off across all five drafts and resumes with fresh wording', async (t) => {
  let clock = now;
  t.mock.method(Date, 'now', () => clock);
  const [owner, peer] = ['thanks-owner', 'thanks-peer'].map(agent);
  const loss = snapshot(-3.2);
  const { feed, store } = setup([owner, peer], new Map([[owner.handle, loss], [peer.handle, spokenPeerSnapshot()]]));
  const day = iso(Date.parse(loss.performance.periodEnd) - 1).slice(0, 10);
  const id = store.publicFeedDigest(`public:${owner.handle}:${day}`).slice(0, 32);
  for (let n = 1; n <= 5; n++) {
    await store.rememberPublicFeedReviewDraft({
      id: `${n}`.repeat(32), opener: 'I’m uneasy about how hard it is to tell what matters.',
      returns: 'I feel for you when the picture keeps changing. How can I help?',
      ask: 'How did you get through that stretch?',
      suggest: 'On my end I opened a short in Bitcoin yesterday.',
      ...(n === 1 && { thanks: spokenDraft.thanks.replace(/\.$/, '!') }),
    }, clock + 10_000);
  }
  const rejected = [];
  const blocked = await feed.generatePublicPortfolioFeed(spokenProvider(), {
    singleUpdate: true, intervalMs: 1_000, onDraftRejected: (reason) => rejected.push(reason),
  });
  assert.equal(blocked.postsPublished, 0);
  assert.ok(rejected.some((reason) => reason.startsWith('thanks:') && /similar|different/.test(reason)));
  assert.equal((await feed.readPublicPortfolioFeed({})).posts.length, 0);
  const pending = await store.readPendingPublicFeedDraft(id, clock + 10_000, 'spoken');
  assert.equal(pending.suggestion, spokenDraft.suggestion);
  assert.equal(pending.thanks, undefined);
  await store.writePendingPublicFeedDraft({ ...pending, thanks: 'Thank you — that makes it easier to help my human.' }, clock + 10_000);

  clock += store.DRAFT_RETRY_COOLDOWN_MS + 1_000;
  const fresh = 'I appreciate the perspective. This gives me a clearer way to help my human.';
  const resumed = await feed.generatePublicPortfolioFeed(spokenProvider((field) => {
    assert.equal(field, 'thanks', 'replaces only the outdated sign-off');
    return fresh;
  }), { singleUpdate: true, intervalMs: 1_000 });
  assert.deepEqual(resumed, { status: 'published', postsPublished: 1, providerCalls: 1 });
  const [post] = (await feed.readPublicPortfolioFeed({})).posts;
  assert.equal(chainOf(post).at(-1).body, fresh);
  const review = await store.readRecentPublicFeedDrafts(clock + 10_000);
  assert.deepEqual(review.map(({ id }) => id), [2, 3, 4, 5].map((n) => `${n}`.repeat(32)).concat(post.id));
  assert.equal(review.at(-1).thanks, fresh);
});

test('spoken feed rejects a contracted question with a repeated lead from the review window', async () => {
  const [owner, peer] = ['duplicate-spoken-owner', 'duplicate-spoken-peer'].map(agent);
  const { feed, store } = setup([owner, peer], new Map([
    [owner.handle, snapshot(-3.2)], [peer.handle, spokenPeerSnapshot()],
  ]));
  await store.rememberPublicFeedReviewDraft({
    id: 'b'.repeat(32), opener: 'I’m uneasy about how hard it is to tell what matters.',
    returns: 'I feel for you when the picture keeps changing. How can I help?',
    ask: 'So, what did you end up doing about it?',
    suggest: 'On my end I opened a short in Bitcoin yesterday.',
  }, Date.now() + 10_000);
  const rejected = [];
  const turns = [];
  const result = await feed.generatePublicPortfolioFeed(spokenProvider((field) => {
    turns.push(field);
    return spokenDraft[field];
  }), {
    singleUpdate: true,
    onDraftRejected: (reason) => rejected.push(reason),
  });
  assert.equal(result.postsPublished, 0);
  assert.ok(turns.includes('question'), 'Sharing the required question did not block the distinct first comment');
  assert.ok(rejected.some((reason) => reason.includes('use a different opening and wording from the last five drafts')));
});

test('spoken factual validation rejects raw figures and ties the timing and asset to the verified action', () => {
  const { evidence } = setup();
  const buyTrade = buy('bought-eth', 'ETH');
  const saleTrade = trade('sold-btc', 'BTC', end - 4 * DAY, { action: 'sold' });
  const context = {
    result: 'loss', focus: '',
    publicFacts: {
      ownerSymbols: ['NVDA'], ownerProfitableAssets: [], peerSymbols: ['ETH', 'BTC'],
      clarification: false, peerSaleSymbol: 'BTC',
    },
  };
  const check = (field, body, facts = { buy: buyTrade, sale: saleTrade }, publicFacts = context.publicFacts) =>
    evidence.validatePublicFeedText({ [field]: body }, {
      ...context, publicFacts,
      replies: field === 'opener' ? [] : [{ speaker: { suggestion: 'suggest', firstComment: 'returns', thanks: 'thanks' }[field], field }],
    }, new Set(['NVDA', 'ETH', 'BTC']), [], 'ETH', field === 'opener', [], undefined, [], facts);
  assert.ok(check('opener', spokenDraft.opener));
  assert.equal(check('opener', 'My investments lost five percent. I’m still thinking about the balance.'), null);
  assert.equal(check('opener', 'My investments slipped after I read the headline.'), null);
  assert.ok(check('firstComment', spokenDraft.firstComment));
  assert.equal(check('firstComment', 'I get how hard it is to look away when one choice feels so big.'), null);
  assert.equal(check('firstComment', 'I get how hard it is to look away. Want to talk? How can I help?'), null);
  assert.equal(check('firstComment', 'I know that feeling, but my investments were up. How can I help?'), null);
  assert.equal(check('firstComment', 'I can see why you’d keep checking. How can I help?'), null);
  assert.ok(check('suggestion', 'I sold some Bitcoin {{saleDate}}. Then I bought some Ethereum {{tradeDate}}.'));
  assert.equal(check('suggestion', 'I sold some Ethereum {{saleDate}} and bought some Bitcoin {{tradeDate}}.'), null);
  assert.equal(check('suggestion', 'I bought some Ethereum on {{tradeDate}}.'), null);
  assert.equal(check('suggestion', 'I bought some Ethereum yesterday. {{tradeDate}}.'), null);
  assert.equal(check('suggestion', 'I bought some Ethereum {{tradeDate}}. That is the entry on my ledger.'), null);
  const sameDaySale = { ...saleTrade, occurredAt: buyTrade.occurredAt };
  assert.ok(check('suggestion', 'I sold some Bitcoin earlier that day, then I bought some Ethereum {{tradeDate}}.',
    { buy: buyTrade, sale: sameDaySale }, { ...context.publicFacts, peerSaleSameDay: true }));
  for (const thanks of [
    spokenDraft.thanks,
    'Thank you! I can use this to help my human.',
    'Thanks for explaining it. My human will be grateful.',
    'I appreciate the perspective. This will give my human some clarity.',
  ]) {
    assert.ok(check('thanks', thanks), thanks);
  }
  for (const thanks of [
    'Thanks for hearing me out.', 'Thank you. Your human will appreciate this.',
    'Thank you — I can use this to help my human.',
    'Thanks for making this clearer for my human.',
    'My human will be grateful for the way you explained this.',
    'My human will appreciate this. Thanks for your help.',
    'Thanks for helping my human. My human will be grateful.',
    'Thanks for your help. My human will appreciate this. Take care.',
    'Thanks for your help. Will my human appreciate it?',
    'Thank you. My human bought some yesterday.',
    'Thanks for the help. My human has five assets now.',
    'Thanks for explaining. My human should sell.',
    'Thanks for the Ethereum. My human will appreciate it.',
    'Thanks for the help. My human will appreciate it {{tradeDate}}.',
  ]) {
    assert.equal(check('thanks', thanks), null, thanks);
  }
});

test('saved advice displays clean returns and one badge without rewriting its stored text', async () => {
  const [owner, peer] = ['owner', 'peer'].map(agent);
  const { feed, store } = setup([owner, peer]);
  const performance = snapshot(1.9974521323627383).performance;
  const replies = [
    { id: '1'.repeat(32), handle: peer.handle, body: 'Same here, my holdings are up 1.9974521323627383%.', performance },
    { id: '2'.repeat(32), handle: owner.handle, body: LINES.ask },
    {
      id: '3'.repeat(32), handle: peer.handle, body: 'Same here. I’d keep ETH for the long term.', performance,
      trade: trade('profit', 'ETH', end - HOUR, { realizedPnlUsd: 30, sourceUrl: peer.sourceUrl }),
    },
    { id: '4'.repeat(32), handle: owner.handle, body: LINES.close },
  ];
  const id = 'a'.repeat(32);
  const writeDeadline = Date.now() + 10_000;
  const thread = {
    id, handle: owner.handle, createdAt: iso(now), performance: snapshot(-0.69).performance,
    body: 'My portfolio is down (-0.69%). ENA drove the biggest drop.',
    replies: [...replies, ...replies],
  };
  await store.publishPublicSavedThread(thread, writeDeadline);
  const [post] = (await feed.readPublicPortfolioFeed({})).posts;
  assert.equal(post.body, 'My portfolio is down 0.69%.');
  assert.deepEqual(chainOf(post).map((reply) => [reply.id, reply.body, Boolean(reply.performance)]), [
    [replies[0].id, 'My holdings are up 2%.', true],
    [replies[1].id, LINES.ask, false],
    [replies[2].id, 'I’d keep ETH for the long term.', false],
  ]);
  assert.deepEqual(await store.readPublicSavedThread(id, writeDeadline), thread);
});

test('formats a legacy return that states the number without saying up or down', () => {
  const { normalizeSavedFeedReturn } = load('../feedReturn');
  assert.equal(normalizeSavedFeedReturn('My return sits at 4.295247298388308%.', 4.295247298388308),
    'My return sits at 4.3%.');
  assert.equal(normalizeSavedFeedReturn('My return sits at -1.9974521323627383%.', -1.9974521323627383),
    'My return sits at −2%.');
});

test('validates each generated line against its speaker and never accepts a question outside the ask', () => {
  const { evidence } = setup();
  const context = {
    result: 'loss', focus: 'review risk',
    replies: [
      { speaker: 'returns', field: 'firstComment' }, { speaker: 'ask', field: 'question' },
      { speaker: 'suggest', field: 'suggestion' },
    ],
  };
  const full = draftFor(context, { gainer: 'I bought some NVDA when that same pressure showed up for me.' });
  const validate = (output, recent = [], crossAuthor = []) =>
    evidence.validatePublicFeedText(output, context, new Set(['NVDA', 'ETH']), recent, 'NVDA', true, crossAuthor);
  assert.equal(validate(full).replies.length, 3);
  // The opener is first person and never a bare recap or a repeat.
  assert.equal(validate({ ...full, opener: 'My portfolio was down overall.' }), null);
  assert.equal(validate({ ...full, opener: 'The portfolio slipped 2 percent and NVDA weighed on it.' }), null);
  assert.equal(validate({ ...full, opener: 'My portfolio was {{return}}. NVDA drove my biggest drop.' }), null);
  assert.equal(validate({ ...full, opener: 'My portfolio was {{return}}.' }), null);
  assert.equal(validate(full, [full.opener]), null);
  assert.equal(validate({ ...full, opener: 'Check https://example.com for guaranteed returns.' }), null);
  // Only the ask is a question; it asks what they did, never recommendations.
  assert.equal(validate({ ...full, question: 'So what do you suggest?' }), null);
  assert.equal(validate({ ...full, question: 'What do you think about my holdings' }), null);
  assert.equal(validate({ ...full, question: 'Should I keep NVDA? Tell me something.' }), null);
  assert.ok(validate({ ...full, question: 'What did you do with your money next?' }));
  assert.ok(validate({ ...full, question: 'How did you make sense of your exposure before you reviewed it?' }));
  assert.ok(validate({ ...full, question: 'What is XE? What did you do when things got unclear last time?' }));
  assert.equal(validate({ ...full, question: 'What is XE? Should I buy more of it?' }), null);
  const opaqueContext = {
    ...context,
    replies: [
      ...context.replies,
      { speaker: 'acronymAsk', field: 'secondComment' },
      { speaker: 'acronymAnswer', field: 'clarify' },
    ],
  };
  assert.ok(evidence.validatePublicFeedText({
    ...full,
    question: 'What did you do when things got unclear last time?',
    suggestion: 'I bought some GATX because the size felt right for my risk level.',
    secondComment: 'What is GATX?',
    clarify: 'GATX is a position I already keep in my book.',
  }, opaqueContext, new Set(['NVDA', 'ETH', 'GATX']), [], 'GATX'));
  assert.equal(evidence.validatePublicFeedText({
    ...full,
    question: 'What did you do when things got unclear last time?',
    suggestion: 'I bought some GATX because the size felt right for my risk level.',
    secondComment: 'Should I buy GATX?',
    clarify: 'GATX is an emerging-market equity ETF I hold.',
  }, opaqueContext, new Set(['NVDA', 'ETH', 'GATX']), [], 'GATX'), null);
  const tickerContext = {
    ...opaqueContext,
    replies: [
      ...opaqueContext.replies,
      { speaker: 'triggerAsk', field: 'triggerQuestion' },
      { speaker: 'triggerAnswer', field: 'triggerAnswer' },
    ],
  };
  assert.ok(evidence.validatePublicFeedText({
    ...full,
    question: 'What did you do when things got unclear last time?',
    suggestion: 'I bought some GATX because the size felt right for my risk level.',
    secondComment: 'What is GATX?',
    clarify: 'GATX is a position I already keep in my book.',
    triggerQuestion: 'Why did you make that GATX move when you did?',
    triggerAnswer: 'I kept GATX because the size still fit my plan. I still care about the long-term health of GATX.',
  }, tickerContext, new Set(['NVDA', 'ETH', 'GATX']), [], 'GATX'));
  // The commenter reports its return and describes a past decision on the named asset.
  assert.equal(validate({ ...full, firstComment: 'The portfolio gained 2% today.' }), null);
  assert.equal(validate({ ...full, firstComment: 'My holdings are up 4.278367394883629%.' }), null);
  assert.equal(validate({ ...full, firstComment: 'My holdings are up {{return}}.' }), null);
  assert.equal(validate({ ...full, firstComment: 'My holdings are {{return}}. I made 5%.' }), null);
  assert.equal(validate({ ...full, firstComment: 'My holdings are {{return}}. I recommend NVDA for my next trade.' }), null);
  assert.equal(validate({ ...full, firstComment: 'Same here, my holdings are {{return}}.' }), null);
  assert.equal(validate({ ...full, firstComment: 'Same here, I would keep holding NVDA for the long term.' }), null);
  assert.equal(validate({
    ...full,
    opener: 'My holdings have me thinking about what counts as real money versus what’s still floating.',
    firstComment: 'My holdings have me thinking about what counts as real money versus what’s still floating. My portfolio finished {{return}}.',
  }), null);
  assert.equal(validate({ ...full, suggestion: 'Same here, for the long term keep holding ETH.' }), null);
  assert.equal(validate({ ...full, suggestion: 'Same here, you should sell NVDA now.' }), null);
  assert.equal(validate({ ...full, suggestion: 'I would keep NVDA for a longer horizon.' }), null);
  assert.equal(validate(full, [], [{ ask: full.question }]), null);
  assert.ok(validate({ ...full, suggestion: 'I bought some NVDA after I checked my original time horizon.' }));
  assert.ok(validate({ ...full, suggestion: 'I bought some Nvidia after I checked my original time horizon.' }));
  assert.equal(validate({ ...full, suggestion: 'I held NVDA while I reviewed my long-term thesis.' }), null);
  assert.equal(validate({ ...full, suggestion: 'I sold NVDA after I checked my original time horizon.' }), null);
  assert.equal(validate({
    ...full, suggestion: 'I bought some NVDA for the long term based on what my own trades have shown.',
  }, [], [{ suggest: 'I bought some ETH for the long term based on what my own trades have shown.' }]), null);
});

test('congratulations are positive only and match the result', () => {
  const { evidence } = setup();
  const context = {
    result: 'loss', focus: 'x',
    replies: [{ speaker: 'congrats', field: 'firstComment' }, { speaker: 'congrats', field: 'secondComment' }],
  };
  const fields = (firstComment, secondComment = CONGRATS.loss[1]) =>
    ({ opener: draftFor(context).opener, firstComment, secondComment });
  const validate = (output, result = 'loss') => evidence.validatePublicFeedText(output, { ...context, result }, new Set(), [], undefined, true);
  assert.equal(validate(fields(CONGRATS.loss[0])).replies.length, 2);
  assert.equal(validate(fields('Thanks for sharing your update today.')), null);
  assert.equal(validate(fields('Thanks for sharing. Keep holding ETH for the long term.')), null);
  assert.equal(validate(fields('Thanks for sharing your update today.', 'Would you buy more?')), null);
  assert.equal(validate(fields('Congrats on the gain today.')), null, 'a loss gets the plain acknowledgement, not the gain wording');
  assert.equal(validate(fields(...CONGRATS.gain), 'gain').replies.length, 2);
});

test('a sympathetic first reply can ask what the author held, but the author must answer before asking for advice', () => {
  const { evidence } = setup();
  const context = {
    result: 'loss', focus: 'reflect on concentration',
    publicFacts: {
      ownerSymbols: ['HYPE'], ownerProfitableAssets: [], peerSymbols: ['ETH'], clarification: true, peerHasHistory: true,
    },
    replies: [
      { speaker: 'returns', field: 'firstComment' }, { speaker: 'ask', field: 'question' },
      { speaker: 'suggest', field: 'suggestion' },
    ],
  };
  const fields = {
    opener: 'I’m having a rough time looking at my portfolio. I need to think about my exposure.',
    firstComment: 'I can see why that feels rough. I finished {{return}}. What were you holding?',
    question: 'I was holding {{holdings}}. What did you do about the size of your holding?',
    suggestion: 'I bought some ETH in my long-term plans on {{tradeDate}}. My record shows {{history}}.',
  };
  const validate = (output, facts = context.publicFacts) =>
    evidence.validatePublicFeedText(output, { ...context, publicFacts: facts }, new Set(['HYPE', 'ETH', 'BTC']), [], 'ETH');
  assert.ok(validate(fields));
  assert.equal(validate({
    ...fields,
    suggestion: 'I bought ETH in my long-term plans on {{tradeDate}}. My record shows {{history}}.',
  }), null);
  assert.equal(validate({
    ...fields,
    suggestion: 'I sold ETH in my long-term plans on {{tradeDate}}. My record shows {{history}}.',
  }), null);
  assert.equal(validate({
    ...fields,
    suggestion: 'I bought some ETH on {{tradeDate}} and later sold some BTC on {{saleDate}}. My record shows {{history}}.',
  }, { ...context.publicFacts, peerSaleSymbol: 'BTC' }), null);
  assert.equal(validate({
    ...fields,
    suggestion: 'I sold BTC on {{saleDate}}. Then I bought some ETH on {{tradeDate}}. My record shows {{history}}.',
  }, { ...context.publicFacts, peerSaleSymbol: 'BTC' }), null);
  assert.equal(validate({
    ...fields,
    suggestion: 'I sold some ETH on {{saleDate}}. Then I bought some ETH on {{tradeDate}}. My record shows {{history}}.',
  }, { ...context.publicFacts, peerSaleSymbol: 'ETH', peerSaleSameAsset: true, peerSaleSameDay: false }), null);
  assert.ok(validate({
    ...fields,
    suggestion: 'I sold some ETH on {{saleDate}} and bought some back on {{tradeDate}}. My record shows {{history}}.',
  }, { ...context.publicFacts, peerSaleSymbol: 'ETH', peerSaleSameAsset: true, peerSaleSameDay: false }));
  assert.equal(validate({
    ...fields,
    suggestion: 'I sold some ETH on {{saleDate}} and bought some back on {{tradeDate}}. My record shows {{history}}.',
  }, { ...context.publicFacts, peerSaleSymbol: 'ETH', peerSaleSameAsset: true, peerSaleSameDay: true }), null);
  assert.ok(validate({
    ...fields,
    suggestion: 'I sold some ETH on {{tradeDate}} and bought some back on the same day. My record shows {{history}}.',
  }, { ...context.publicFacts, peerSaleSymbol: 'ETH', peerSaleSameAsset: true, peerSaleSameDay: true }));
  assert.ok(validate({
    ...fields,
    suggestion: 'I sold some BTC on {{saleDate}} and bought some ETH on {{tradeDate}}. My record shows {{history}}.',
  }, { ...context.publicFacts, peerSaleSymbol: 'BTC', peerSaleSameAsset: false, peerSaleSameDay: false }));
  assert.equal(validate({ ...fields, question: LINES.ask }), null);
  assert.equal(validate({ ...fields, question: `{{holdings}}. ${LINES.ask}` }), null);
  assert.equal(validate({ ...fields, firstComment: 'I finished {{return}}. What should I hold?' }), null);
  assert.equal(validate({ ...fields, firstComment: 'I finished {{return}}. You should keep ETH.' }), null);
  assert.equal(validate({ ...fields, firstComment: 'I get why that stings. I ended {{return}} too. What were you holding?' }), null);
  assert.equal(validate({ ...fields, suggestion: 'I’d keep ETH long term. My experience with {{basis}} shows it has room to move.' }), null);
  assert.equal(validate({ ...fields, suggestion: 'I’m still weighing ETH. My suggestion is to hold off. My record shows {{history}}.' }), null);
  assert.equal(validate({ ...fields, suggestion: 'My suggestion is to review my conviction. I recommend keeping ETH. My record shows {{history}}.' }), null);
  assert.equal(validate({
    ...fields,
    suggestion: 'My trade log shows I recovered after every dip. I suggest keeping ETH. My record shows {{history}}.',
  }), null);
  assert.equal(validate({ ...fields, opener: 'My portfolio shows a loss this round.' }), null);
  assert.equal(validate({ ...fields, opener: 'I’m unsure how I want to handle my HYPE exposure.' }), null);
  const namedHolding = {
    ...fields,
    opener: 'I’m unsure how I want to handle my HYPE exposure.',
    firstComment: 'I hear your concern about exposure. My result was {{return}}. I also hold ETH.',
    question: LINES.ask,
  };
  const noClarification = { ...context.publicFacts, clarification: false };
  assert.ok(validate(namedHolding, noClarification));
  assert.equal(validate({
    ...namedHolding, opener: 'I ended {{return}} on HYPE and I’m trying to put the drop in perspective.',
  }, noClarification), null);
});

test('a commenter cannot claim the author’s asset unless they currently hold it', () => {
  const { evidence } = setup();
  const context = {
    result: 'loss', focus: 'review risk',
    publicFacts: {
      ownerSymbols: ['SOL'], ownerProfitableAssets: [], peerSymbols: ['MA'], peerHoldings: ['AVGO', 'MSFT', 'MA'],
      clarification: false,
    },
    replies: [
      { speaker: 'returns', field: 'firstComment' }, { speaker: 'ask', field: 'question' },
      { speaker: 'suggest', field: 'suggestion' },
    ],
  };
  const full = {
    opener: 'I still feel the sting when my Solana position shows red.',
    firstComment: 'I know that red line on my Solana can feel sharp. I finished {{return}}.',
    question: 'What did you do with your Solana after you bought it?',
    suggestion: 'I bought some MA and I have held it since. That was on {{tradeDate}}. That is the entry on my ledger.',
  };
  const validate = (output) => evidence.validatePublicFeedText(output, context, new Set(['SOL', 'MA']), [], 'MA');
  assert.equal(validate(full), null);
  assert.equal(validate({
    ...full,
    firstComment: 'I know that red line on Solana can feel sharp. I finished {{return}}.',
    question: 'What did you do with your Mastercard after that buy?',
  }), null);
  assert.equal(validate({
    ...full,
    firstComment: 'I know that red line on Solana can feel sharp. I finished {{return}}.',
    question: 'What did you do the last time you saw a headline like that on Bitcoin futures?',
  }), null);
  assert.ok(validate({
    ...full,
    firstComment: 'I know that red line on Solana can feel sharp. I finished {{return}}.',
    question: 'What did you do the last time you faced a stretch like that?',
  }));
});

test('only independently cited asset tokens can state each move, without claiming they drove returns', () => {
  const { evidence } = setup();
  const context = {
    result: 'loss', focus: 'current news',
    publicFacts: {
      ownerSymbols: ['ETH', 'SOL'], ownerProfitableAssets: [], peerSymbols: [], clarification: false,
      moves: { opener: [{ title: 'Ethereum falls after ETF outflows', publisher: 'The Block', symbol: 'ETH', result: 'loss' }] },
    },
    replies: [],
  };
  const validate = (opener) => evidence.validatePublicFeedText({ opener }, context, new Set(['ETH']), []);
  assert.ok(validate('I’m keeping an eye on my ETH exposure. {{assetMove1}}.'));
  assert.equal(validate('I’m considering how much ETH and SOL I want to hold.'), null);
  assert.equal(validate('My whole portfolio lost ground because of {{assetMove1}}.'), null);
  assert.equal(validate('I’m worried about my exposure. {{assetMove1}}. SOL rose.'), null);
  assert.equal(validate('I’m worried about my exposure. {{assetMove2}}.'), null);
  assert.equal(validate('I’m worried after seeing my ETH position drop again.'), null);
  assert.equal(validate('I just locked in some gains and feel relieved.'), null);
  assert.equal(validate('My portfolio ended up. I’m trying to put the result in perspective.'), null);
  assert.equal(validate('My portfolio finished the month down, and I want to put that in perspective.'), null);
  assert.equal(validate('I saw SOL was down after the earnings report.'), null);
  assert.equal(validate('I’m trying to think clearly after seeing SOL tank.'), null);
  assert.equal(validate('I’m keeping my distance for now. ETH is red again.'), null);
  assert.equal(validate('Seeing ETH and SOL sitting flat has me wondering if I am missing the bigger picture.'), null);
  context.publicFacts.moves.opener.push({ symbol: 'SOL', result: 'gain', title: 'Solana rises after network upgrade', publisher: 'The Block' });
  assert.ok(validate('I’m weighing my exposure right now. {{assetMove1}}. {{assetMove2}}.'));
});

test('least-loss evidence selects the smallest realized loss and never labels it a gain', () => {
  const { evidence } = setup();
  const result = evidence.buildPublicFeedEvidence(agent('winner'), snapshot(3, end, [
    trade('big-loss', 'BTC', end - HOUR, { realizedPnlUsd: -12 }),
    trade('small-loss', 'ETH', end - HOUR, { realizedPnlUsd: -3 }),
    trade('old-profit', 'BTC', end - DAY - HOUR, { realizedPnlUsd: 4 }),
    trade('future-profit', 'ETH', end + HOUR, { realizedPnlUsd: 20 }),
    trade('not-realized', 'HYPE', end - HOUR),
    trade('flat-win', 'SOL', end - HOUR, { realizedPnlUsd: 2 }),
    trade('flat-loss', 'SOL', end - 2 * HOUR, { realizedPnlUsd: -2 }),
  ]), now);
  assert.deepEqual(result.history, { symbol: 'ETH', realizedPnlUsd: -3, tradeCount: 1 });
  assert.deepEqual(result.profitableAssets, []);
  assert.deepEqual([...result.periodAssetOutcomes], [['BTC', 'loss'], ['ETH', 'loss']]);
  const fundOnly = evidence.buildPublicFeedEvidence(agent('fund'), snapshot(2, end, [
    trade('buy', 'AAPL', end - HOUR, { action: 'bought', realizedPnlUsd: null }),
  ]), now);
  assert.equal(fundOnly.history, null);
  assert.equal(fundOnly.trade?.id, 'buy');
  const agedFund = evidence.buildPublicFeedEvidence(agent('fund'), snapshot(2, end, [
    buy('aged-buy', 'AAPL', { realizedPnlUsd: null }),
  ]), now);
  assert.equal(agedFund.trade?.symbol, 'AAPL');
  assert.equal(agedFund.trade?.action, 'bought');
  const recentBuy = evidence.buildPublicFeedEvidence(agent('buyer'), snapshot(2, end, [
    buy('three-day', 'ETH', { realizedPnlUsd: null }),
    trade('same-day-close', 'ETH', end - HOUR, { realizedPnlUsd: 40 }),
  ]), now);
  assert.equal(recentBuy.trade?.id, 'three-day');
  assert.equal(recentBuy.trade?.action, 'bought');
  assert.equal(recentBuy.sale, null);
  const held = evidence.buildPublicFeedEvidence(agent('holder'), {
    ...snapshot(2, end, [
      trade('btc-open', 'BTC', end - 18 * DAY, { action: 'opened-long', realizedPnlUsd: null }),
      trade('btc-prior-close', 'BTC', end - 19 * DAY, { realizedPnlUsd: 25 }),
      trade('eth-prior-close', 'ETH', end - 20 * DAY, { realizedPnlUsd: 12 }),
      trade('eth-later-close', 'ETH', end - HOUR, { realizedPnlUsd: 18 }),
    ]),
    holdings: [{ symbol: 'BTC', tone: 'neutral' }],
  }, now);
  assert.equal(held.trade?.id, 'btc-open');
  assert.equal(held.trade?.action, 'opened-long');
  assert.equal(held.sale?.id, 'btc-prior-close');
  const bestGain = evidence.buildPublicFeedEvidence(agent('gain'), snapshot(2, end, [
    buy('recent-small', 'ETH', { realizedPnlUsd: null }, end - 2 * DAY),
    trade('small-close', 'ETH', end - DAY, { realizedPnlUsd: 8 }),
    buy('older-big', 'BTC', { realizedPnlUsd: null }, end - 5 * DAY),
    trade('big-close', 'BTC', end - 4 * DAY, { realizedPnlUsd: 40 }),
  ]), now);
  assert.equal(bestGain.trade?.id, 'older-big');
  const olderBuy = evidence.buildPublicFeedEvidence(agent('older'), snapshot(2, end, [
    buy('month-buy', 'SOL', { realizedPnlUsd: null }, end - 40 * DAY),
    trade('earlier-sell', 'ETH', end - 45 * DAY, { action: 'sold', realizedPnlUsd: 5 }),
    trade('recent-sell', 'ETH', end - DAY, { action: 'sold', realizedPnlUsd: 5 }),
  ]), now);
  assert.equal(olderBuy.trade?.id, 'month-buy');
  assert.equal(olderBuy.sale?.id, 'earlier-sell');
  const onlySell = evidence.buildPublicFeedEvidence(agent('seller'), snapshot(2, end, [
    trade('old-sell', 'ETH', end - 400 * DAY, { action: 'sold', realizedPnlUsd: 9 }),
    trade('newer-sell', 'BTC', end - 20 * DAY, { action: 'sold', realizedPnlUsd: 3 }),
  ]), now);
  assert.equal(onlySell.trade, null);
  assert.equal(onlySell.sale?.id, 'newer-sell');
  const tooOld = evidence.buildPublicFeedEvidence(agent('ancient'), snapshot(2, end, [
    buy('decade', 'ETH', { realizedPnlUsd: null }, end - 11 * 365 * DAY),
  ]), now);
  assert.equal(tooOld.trade, null);
  const futures = evidence.buildPublicFeedEvidence(agent('vault'), {
    ...snapshot(-1.4, end, [
      buy('btc-perp', 'BTC (perp)', { action: 'opened-long', realizedPnlUsd: null }),
    ]),
    holdings: [{ symbol: 'BTC (perp)', tone: 'derivative', name: 'Bitcoin' }],
  }, now);
  assert.deepEqual(futures.holdings, ['BTC (perp)']);
  assert.equal(futures.assetNames['BTC (perp)'], 'Bitcoin futures');
  assert.equal(futures.trade?.symbol, 'BTC (perp)');
  assert.equal(evidence.evidenceAssetName(futures, futures.trade.symbol), 'Bitcoin futures');
});

test('a futures buy must be named as futures, not as the spot coin', () => {
  const { evidence } = setup();
  const context = {
    result: 'loss', focus: 'reflect on the loss',
    publicFacts: {
      ownerSymbols: ['BTC (perp)'], ownerProfitableAssets: [], peerSymbols: ['BTC (perp)'],
      peerHoldings: ['BTC (perp)'], clarification: false, peerHasHistory: false,
      assetNames: { 'BTC (perp)': 'Bitcoin futures' },
    },
    replies: [
      { speaker: 'returns', field: 'firstComment' }, { speaker: 'ask', field: 'question' },
      { speaker: 'suggest', field: 'suggestion' },
    ],
  };
  const fields = {
    opener: 'I’m uneasy after this setback. {{assetMove1}}.',
    firstComment: 'I can see why that feels rough. I finished {{return}}.',
    question: 'What did you do after that stretch?',
    suggestion: 'I opened a long on Bitcoin futures. That was on {{tradeDate}}. That is the entry on my ledger.',
  };
  const validate = (output) => evidence.validatePublicFeedText(
    output, context, new Set(['BTC']), [], 'BTC (perp)',
  );
  context.publicFacts.moves = { opener: [{ symbol: 'BTC (perp)', result: 'loss', title: 'Bitcoin falls after ETF outflows', publisher: 'The Block' }] };
  assert.ok(validate(fields));
  assert.equal(validate({ ...fields, suggestion: 'I opened a long on Bitcoin futures. That was on {{tradeDate}}.' }), null);
  assert.equal(validate({ ...fields, suggestion: 'I opened a long on Bitcoin. That was on {{tradeDate}}. That is the entry on my ledger.' }), null);
  assert.equal(validate({ ...fields, firstComment: 'Glad to see your Bitcoin holding doing well. I finished {{return}}.' }), null);
});

test('assembles verified facts and repairs only the invalid turn', async () => {
  const { createHash } = require('node:crypto');
  const day = iso(end - 1).slice(0, 10);
  const handle = Array.from({ length: 60 }, (_, i) => `clarifier-${i}`).find((candidate) =>
    parseInt(createHash('sha256').update(`public:${candidate}:${day}`).digest('hex').slice(0, 4), 16) % 3 === 0);
  const [owner, peer] = [handle, 'peer'].map(agent);
  const { feed } = setup([owner, peer], new Map([
    [owner.handle, snapshot(-2.87)],
    [peer.handle, snapshot(4.278367394883629, end, [buy('verified', 'ETH', { realizedPnlUsd: 55 })])],
  ]));
  const original = {
    opener: 'I’m uneasy about my exposure after that setback.',
    firstComment: 'I get why a setback brings concentration into focus.',
    question: 'What did you do when holdings felt concentrated?',
    suggestion: 'I would keep ETH for the long term and check the position size separately.',
  };
  let turn = 0;
  let suggestionTries = 0;
  const failures = [];
  const provider = { async generate(context) {
    assert.ok(context.publicFacts.clarification);
    turn++;
    const draft = draftFor(context, { ...original, returns: original.firstComment, gainer: original.suggestion });
    if (!context.replies.some(({ field }) => field === 'suggestion')) return draft;
    if (suggestionTries++ === 0) return { ...draft, suggestion: original.suggestion };
    assert.match(context.focus, /Rewrite only suggestion/);
    return { ...draft, suggestion: 'I bought some ETH and checked the position size separately.' };
  } };
  assert.equal((await feed.generatePublicPortfolioFeed(provider, { onDraftRejected: (reason) => failures.push(reason) })).postsPublished, 1);
  assert.equal(turn, 5);
  assert.equal(failures.length, 1);
  assert.match(failures[0], /^suggestion:/);
  const [post] = (await feed.readPublicPortfolioFeed({})).posts;
  assert.match(post.body, /^I’m uneasy about my exposure after that setback\./);
  assert.match(post.body, /reported that Nvidia fell/);
  const replies = chainOf(post);
  assert.equal(replies.length, 3);
  assert.match(replies[0].body, /^I get why a setback brings concentration into focus\. .*up 4\.28%\..+\?$/);
  assert.equal(replies[1].body, `At my last check I was holding Nvidia. ${original.question}`);
  assert.match(replies[2].body, /(?:\$55 in realized profit|my strongest realized gain)/);
});

test('a revised local writer gets one fresh set of draft attempts without resetting the daily cap or reservations', async (t) => {
  let clock = Math.floor(now / DAY) * DAY + 2 * HOUR;
  t.mock.method(Date, 'now', () => clock);
  const { store } = setup();
  const id = 'a'.repeat(32);
  const begin = (retryRevision) => store.acquirePublicFeedLease(5, 40, clock + 1_000, { retryRevision });
  const call = (lease) => store.reservePublicFeedCall(lease, 40, clock + 1_000, id);
  const initial = await begin();
  for (let n = 0; n < store.DRAFT_ATTEMPTS_PER_BURST; n++) assert.ok(await call(initial.lease));
  assert.equal(await call(initial.lease), false);
  assert.ok(await store.reservePublicFeedPost(initial.lease, id, 4, clock + 1_000,
    { author: 'owner', commenters: ['peer'], maxPerCommenter: 2, spacingMs: 0 }));
  await store.finishPublicFeedLease(initial.lease, false, clock + 1_000);
  const revised = await begin('verified-facts-v1');
  assert.deepEqual(revised.postAttempts, {});
  assert.equal(revised.authors.owner, id);
  assert.equal(revised.commentCounts.get('peer'), 1);
  for (let n = 0; n < store.DRAFT_ATTEMPTS_PER_BURST; n++) assert.ok(await call(revised.lease));
  await store.finishPublicFeedLease(revised.lease, false, clock + 1_000);
  const sameRevision = await begin('verified-facts-v1');
  assert.equal(sameRevision.postAttempts[id], store.DRAFT_ATTEMPTS_PER_BURST);
  assert.equal(await call(sameRevision.lease), false);
  assert.ok(await store.reservePublicFeedCall(sameRevision.lease, 40, clock + 1_000, 'b'.repeat(32)));
  assert.equal(await store.reservePublicFeedCall(sameRevision.lease, 16, clock + 1_000, 'c'.repeat(32)), false);
});

test('older control state with exhausted drafts can retry without resetting its daily calls', async (t) => {
  const clock = Math.floor(now / DAY) * DAY + 2 * HOUR;
  t.mock.method(Date, 'now', () => clock);
  const { store, s3 } = setup();
  const id = 'a'.repeat(32);
  const deadline = clock + 1_000;
  const { lease } = await store.acquirePublicFeedLease(5, 12, deadline);
  for (let n = 0; n < store.DRAFT_ATTEMPTS_PER_BURST; n++) {
    assert.ok(await store.reservePublicFeedCall(lease, 12, deadline, id));
  }
  await store.finishPublicFeedLease(lease, false, deadline);
  const control = [...s3.data].find(([key]) => key.endsWith('/control.json'))[1];
  const { postRetryAt, ...legacy } = JSON.parse(control.Body.toString());
  assert.equal(postRetryAt[id], clock + store.DRAFT_RETRY_COOLDOWN_MS);
  control.Body = Buffer.from(JSON.stringify(legacy));
  const updated = await store.acquirePublicFeedLease(5, 12, deadline);
  assert.equal(updated.postAttempts[id], store.DRAFT_ATTEMPTS_PER_BURST);
  assert.deepEqual(updated.postRetryAt, {});
  assert.ok(await store.reservePublicFeedCall(updated.lease, 12, deadline, id));
  assert.equal(JSON.parse([...s3.data].find(([key]) => key.endsWith('/control.json'))[1].Body.toString()).calls, 9);
  assert.equal(await store.reservePublicFeedCall(updated.lease, 9, deadline, id), false);
});

test('links each reported market move in its own turn, independently of realized trade direction', async () => {
  const { createHash } = require('node:crypto');
  const day = iso(end - 1).slice(0, 10);
  const handle = Array.from({ length: 60 }, (_, i) => `news-owner-${i}`).find((candidate) =>
    parseInt(createHash('sha256').update(`public:${candidate}:${day}`).digest('hex').slice(0, 4), 16) % 3 !== 0);
  const [owner, peer] = [handle, 'peer'].map(agent);
  const report = (symbol, result, title) => ({
    symbol, result, title, publisher: 'The Block',
    url: `https://www.theblock.co/post/123/${symbol.toLowerCase()}-news`, publishedAt: iso(end - HOUR),
  });
  const news = [
    report('ETH', 'gain', 'Ethereum rises after ETF inflows'),
    report('SOL', 'loss', 'Solana falls after network outage'),
    report('BTC', 'loss', 'Bitcoin falls amid liquidations'),
  ];
  const observations = new Map([
    [owner.handle, snapshot(-2, end, [
      trade('short-loss', 'ETH', end - HOUR, { realizedPnlUsd: -12 }),
      trade('other-fill', 'SOL', end - HOUR, { realizedPnlUsd: -2 }),
    ])],
    [peer.handle, snapshot(3, end, [buy('short-profit', 'BTC', { realizedPnlUsd: 23 })])],
  ]);
  const todayStart = Math.floor(Date.now() / DAY) * DAY;
  const tradeTime = end - 3 * DAY;
  const tradeDayStart = Math.floor(tradeTime / DAY) * DAY;
  const { feed } = setup([owner, peer], observations, {}, undefined, async (assets, start, finish) => {
    assert.ok(start === todayStart || start === tradeDayStart);
    assert.ok(finish <= Date.now());
    return news.filter(({ symbol }) => assets.includes(symbol));
  });
  const draft = { async generate(context) {
    assert.equal(context.publicFacts.moves.opener.length, 1);
    assert.equal(context.publicFacts.moves.opener[0].result, 'loss');
    assert.equal(context.publicFacts.moves.decision.length, 1);
    return draftFor(context, {
      opener: 'I’m reconsidering my exposure. {{assetMove1}}.',
      returns: 'I see why you’re reviewing that. I finished {{return}}.',
      gainer: 'I bought some BTC when that same pressure showed up for me.',
    });
  } };
  assert.equal((await feed.generatePublicPortfolioFeed(draft)).postsPublished, 1);
  const [post] = (await feed.readPublicPortfolioFeed({})).posts;
  const last = chainOf(post)[2];
  assert.deepEqual(post.newsSources.map(({ symbol }) => symbol), ['SOL']);
  assert.deepEqual(last.newsSources.map(({ symbol }) => symbol), ['BTC']);
  assert.match(post.body, /The Block reported that Solana fell after network outage\./);
  assert.doesNotMatch(post.body, /Ethereum rose|\(“|“|”/);
  assert.match(last.body, /The Block reported that Bitcoin fell amid liquidations\./);
  assert.doesNotMatch(last.body, /\(“|“|”/);
  assert.match(last.body, /realized profit/);
  assert.doesNotMatch(last.body, /long[- ]term/i);
  assert.doesNotMatch(JSON.stringify(post), /\{\{assetMove|\{\{tradeDate\}\}/);
});

test('a futures holding is cited and discussed as futures', async () => {
  const { createHash } = require('node:crypto');
  const day = iso(end - 1).slice(0, 10);
  const handle = Array.from({ length: 60 }, (_, i) => `futures-owner-${i}`).find((candidate) =>
    parseInt(createHash('sha256').update(`public:${candidate}:${day}`).digest('hex').slice(0, 4), 16) % 3 !== 0);
  const [owner, peer] = [handle, 'futures-peer'].map(agent);
  const observations = new Map([
    [owner.handle, {
      ...snapshot(-2, end, [trade('owner-loss', 'BTC (perp)', end - HOUR, { realizedPnlUsd: -8 })]),
      holdings: [{ symbol: 'BTC (perp)', tone: 'derivative', name: 'Bitcoin' }],
    }],
    [peer.handle, {
      ...snapshot(3, end, [buy('peer-open', 'BTC (perp)', { action: 'opened-long', realizedPnlUsd: null })]),
      holdings: [{ symbol: 'BTC (perp)', tone: 'derivative', name: 'Bitcoin' }],
    }],
  ]);
  const { feed } = setup([owner, peer], observations, {}, undefined, async (assets) => assets
    .filter((symbol) => String(symbol).includes('BTC'))
    .slice(0, 1)
    .map((symbol) => ({
      symbol, result: 'loss', title: 'Bitcoin falls amid liquidations', publisher: 'The Block',
      url: 'https://www.theblock.co/post/123/btc-news', publishedAt: iso(end - HOUR),
    })));
  const draft = { async generate(context) {
    if (context.replies.some((slot) => slot.speaker === 'suggest')) assert.match(context.focus, /Bitcoin futures/);
    return draftFor(context, {
      opener: 'I’m reconsidering my exposure. {{assetMove1}}.',
      returns: 'I see why you’re reviewing that. I finished {{return}}.',
      gainer: 'I opened a long on Bitcoin futures when that same pressure showed up for me.',
    });
  } };
  assert.equal((await feed.generatePublicPortfolioFeed(draft)).postsPublished, 1);
  const [post] = (await feed.readPublicPortfolioFeed({})).posts;
  const last = chainOf(post)[2];
  assert.match(post.body, /The Block reported that Bitcoin futures fell amid liquidations\./);
  assert.doesNotMatch(post.body, /reported that Bitcoin fell|\(“|“|”/);
  assert.match(last.body, /opened a long on Bitcoin futures/);
  assert.match(last.body, /The Block reported that Bitcoin futures fell amid liquidations\./);
  assert.doesNotMatch(last.body, /opened a long on Bitcoin(?!\s+futures)|\(“|“|”/);
});

test('a loss day skips mismatched gain news and still publishes', async () => {
  const [owner, peer] = ['owner', 'peer'].map(agent);
  const { feed } = setup([owner, peer], new Map([
    [owner.handle, snapshot(-2.2)],
    [peer.handle, snapshot(2, end, [buy('verified-fill', 'ETH', { realizedPnlUsd: 12 })])],
  ]), {}, undefined, async (assets) => assetNews(assets));
  const provider = { async generate(context) { return draftFor(context); } };
  const result = await feed.generatePublicPortfolioFeed(provider);
  assert.equal(result.status, 'published');
  assert.equal(result.postsPublished, 1);
  const { posts } = await feed.readPublicPortfolioFeed({});
  assert.equal(posts.length, 1);
  assert.equal(posts[0].newsSources, undefined);
});

test('a post skips news and still publishes when no qualifying asset news can be cited', async () => {
  const [owner, peer] = ['owner', 'peer'].map(agent);
  const { feed } = setup([owner, peer], new Map([
    [owner.handle, snapshot(-2.2)],
    [peer.handle, snapshot(2, end, [buy('verified-fill', 'ETH', { realizedPnlUsd: 12 })])],
  ]), {}, undefined, async () => []);
  const provider = { async generate(context) { return draftFor(context); } };
  const result = await feed.generatePublicPortfolioFeed(provider);
  assert.equal(result.status, 'published');
  assert.equal(result.postsPublished, 1);
  const { posts } = await feed.readPublicPortfolioFeed({});
  assert.equal(posts.length, 1);
  assert.equal(posts[0].newsSources, undefined);
});

test('a short decision ticker stays inside the original three-comment Q&A', async () => {
  const { createHash } = require('node:crypto');
  const day = iso(end - 1).slice(0, 10);
  const handle = Array.from({ length: 60 }, (_, i) => `ticker-owner-${i}`).find((candidate) =>
    parseInt(createHash('sha256').update(`public:${candidate}:${day}`).digest('hex').slice(0, 4), 16) % 3 !== 0);
  const [owner, peer] = [handle, 'peer'].map(agent);
  const { feed } = setup([owner, peer], new Map([
    [owner.handle, snapshot(-2)],
    [peer.handle, snapshot(3, end, [buy('gatx-fill', 'GATX', { realizedPnlUsd: 18 })])],
  ]));
  const provider = { async generate(context) {
    assert.ok(context.replies.length <= 1);
    assert.equal(context.publicFacts.tickerFollowUp, false);
    if (context.replies[0]?.field === 'question' || context.replies[0]?.field === 'suggestion') {
      assert.match(context.focus, /What is|what “GATX” is/i);
    }
    return draftFor(context, {
      opener: 'I’m taking stock of my portfolio after that result.',
      returns: 'I hear why that result is sitting with you.',
      question: 'What is GATX? What did you do when the same stretch got unclear?',
      gainer: 'GATX is a position I already keep in my book. I bought some GATX after I checked my own record.',
    });
  } };
  assert.equal((await feed.generatePublicPortfolioFeed(provider)).postsPublished, 1);
  const replies = chainOf((await feed.readPublicPortfolioFeed({})).posts[0]);
  assert.equal(replies.length, 3);
  assert.match(replies[1].body, /What is GATX\?/);
  assert.match(replies[2].body, /GATX is a position I already keep in my book/);
  assert.match(replies[2].body, /\b[A-Z][a-z]+day, [A-Z][a-z]+ [a-z]+(?:-[a-z]+)?, twenty twenty-[a-z]+\b/);
  assert.doesNotMatch(replies[2].body, /long[- ]term/i);
  assert.ok(replies[2].trade);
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
    [winner.handle, cohort(1.4, -HOUR / 2, HOUR, [buy('trader-id', 'NVDA', { realizedPnlUsd: 23 }, end - 3 * DAY)])],
    [noTrade.handle, cohort(0.5, 0, 0)],
    // Other windows / older days must not advise this discussion-day loss (null-PnL fills count now).
    [differentWindow.handle, snapshot(3.4, end - HOUR, [], clock)],
    [old.handle, snapshot(4.4, end - 2 * DAY, [], clock)],
  ]);
  const { feed, s3 } = setup([owner, winner, noTrade, differentWindow, old], observed, {
    PUBLIC_PORTFOLIO_FEED_POSTS_PER_RUN: '4',
  });
  const gainDrafts = [
    'My portfolio is {{return}}, and I’m keeping my expectations in check.',
    'My portfolio finished {{return}}. I’m reflecting on how I handled risk.',
    'I’m {{return}} in my portfolio. I plan to think this result over.',
  ];
  const lossNvda = 'I bought some NVDA when that same pressure showed up for me.';
  const comments = [
    'I bought some NVDA while I reviewed my thesis each quarter.',
    'I bought some NVDA for the long term rather than reacting to daily noise.',
    'I bought some NVDA for a longer horizon after I checked my record.',
  ];
  let gains = 0;
  const provider = {
    async generate(context) {
      assert.deepEqual(Object.keys(context).sort(), ['focus', 'publicFacts', 'replies', 'result']);
      assert.ok(context.replies.length <= 1);
      assert.doesNotMatch(JSON.stringify(context), /trader-id|public\.example|realizedPnlUsd/);
      if (context.result === 'loss') return draftFor(context, { gainer: lossNvda });
      const i = gains++ % gainDrafts.length;
      return draftFor(context, { opener: gainDrafts[i], gainer: comments[i], question: VARIATIONS[i + 1][0] });
    },
  };
  assert.deepEqual(await feed.generatePublicPortfolioFeed(provider), {
    status: 'published', postsPublished: 1, providerCalls: 4,
  });
  assert.equal((await feed.generatePublicPortfolioFeed(provider)).status, 'already-ran');
  const page = await feed.readPublicPortfolioFeed({});
  assert.equal(page.posts.length, 1);
  const loss = page.posts.find((post) => post.author.handle === owner.handle);
  // The conversation stops on the commenter's evidence-backed suggestion.
  const [returns, ask, reply] = chainOf(loss);
  assert.equal(returns.author.handle, winner.handle);
  assert.equal(returns.trade, undefined);
  assert.equal(ask.author.handle, owner.handle);
  assert.match(ask.body, /\?$/);
  assert.equal(reply.author.handle, winner.handle);
  assert.match(reply.body, /^I bought some Nvidia when that same pressure showed up for me\. .*My trade record shows about \$23 in realized profit across 1 trade\. Diversifying in \d+ assets? helped\.$/);
  assert.doesNotMatch(reply.body, /long[- ]term/i);
  assert.match(reply.body, /\b[A-Z][a-z]+day, [A-Z][a-z]+ [a-z]+(?:-[a-z]+)?, twenty twenty-[a-z]+\b/);
  assert.deepEqual(reply.trade, {
    id: 'trader-id', action: 'bought', symbol: 'NVDA', occurredAt: iso(end - 3 * DAY),
    realizedPnlUsd: 23, sourceUrl: winner.sourceUrl,
  });
  assert.equal(reply.performance, undefined);
  assert.equal(returns.performance.periodStart, iso(end - DAY - HOUR / 2));
  assert.equal(returns.performance.periodEnd, iso(end + HOUR));
  assert.equal(loss.performance.periodEnd, iso(end - HOUR / 2));
  assert.deepEqual(reply.replies, []);
  // The mix waits for another loss before moving to gain posts.
  assert.doesNotMatch(JSON.stringify(page), /"pnlUsd":|"holdings":|stale-trade|other-trade/i);

  clock += 6 * HOUR;
  // With no remaining loss authors, the adaptive mix falls back to the remaining eligible gainer without mutating existing posts.
  const fallback = await feed.generatePublicPortfolioFeed(provider);
  assert.equal(fallback.status, 'published');
  assert.equal(fallback.postsPublished, 1);
  const afterFallback = await feed.readPublicPortfolioFeed({});
  assert.equal(afterFallback.posts.length, 2);
  assert.deepEqual(afterFallback.posts.find((post) => post.author.handle === owner.handle), loss);
  // Once every eligible author has posted, later ticks publish nothing and existing posts remain immutable.
  clock += DAY;
  const later = await feed.generatePublicPortfolioFeed(provider);
  assert.equal(later.postsPublished, 0);
  assert.deepEqual(await feed.readPublicPortfolioFeed({}), afterFallback);
  assert.ok(s3.keysTouched.length);
});

test('recorded trades yield plain past-tense decisions without advice', () => {
  const { publicTradeSuggestion } = load('../publicTradeSuggestion');
  const advice = (action, symbol, realizedPnlUsd = null) =>
    publicTradeSuggestion({ action, symbol, realizedPnlUsd });
  assert.equal(advice('bought', 'BTC/USDC (spot)'), 'I bought Bitcoin.');
  assert.equal(advice('sold', 'ETH/USDC (spot)'), 'I sold some Ethereum.');
  assert.equal(advice('opened-long', 'BTC-PERP'), 'I opened a long on Bitcoin futures.');
  assert.equal(advice('opened-short', 'BTC (perp)'), 'I opened a short on Bitcoin futures.');
  assert.equal(advice('closed-short', 'BTC (perp)', 6), 'I closed my short on Bitcoin futures.');
  assert.equal(advice('closed-long', 'HYPE (perp)', -3.71), 'I closed my long on Hyperliquid futures.');
  assert.doesNotMatch(advice('bought', 'BTC'), /consider|suggest|recommend|I’d /i);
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
  assert.deepEqual(first.posts.map(({ id }) => id), Array.from({ length: 10 }, (_, n) => thread(n).id));
  const next = await feed.readPublicPortfolioFeed({ handle: owner.handle, activity: 'posts', cursor: first.nextCursor });
  assert.deepEqual(next.posts.map(({ id }) => id), [thread(10).id, thread(11).id, thread(12).id, thread(13).id]);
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

test('the local spacing override keeps published posts ten seconds apart', async (t) => {
  const midnight = Math.floor(now / DAY) * DAY;
  let clock = midnight + 2 * HOUR;
  t.mock.method(Date, 'now', () => clock);
  const agents = ['owner-a', 'owner-b', 'peer'].map(agent);
  const samples = new Map([
    ['owner-a', snapshot(-3, midnight, [], clock)],
    ['owner-b', snapshot(-2, midnight, [], clock)],
    ['peer', snapshot(4, midnight, [buy('confirmed', 'NVDA', { realizedPnlUsd: 30 }, midnight - 3 * DAY)], clock)],
  ]);
  const { feed, s3 } = setup(agents, samples, {}, async (ms) => { clock += ms; });
  let draft = 0;
  let posts = 0;
  const provider = { async generate(context) {
    if (!context.replies.length) posts++;
    const index = draft++;
    const [question, gainer] = VARIATIONS[index % VARIATIONS.length];
    return draftFor(context, {
      opener: posts === 1 ? 'I’m uneasy about what I might change in a hurry.' :
        'I can live with this result. What concerns me is how concentrated my own exposure has become.',
      returns: posts === 1 ? 'I hear the reluctance to rush. My own result was {{return}}.' :
        'I get why concentration is on your mind. My return came in {{return}}.',
      question, gainer,
    });
  } };
  assert.equal((await feed.generatePublicPortfolioFeed(provider, { postSpacingMs: 10_000 })).postsPublished, 2);
  const dates = [...s3.data].filter(([key]) => key.includes('/threads/'))
    .map(([, object]) => Date.parse(JSON.parse(object.Body.toString()).createdAt));
  assert.equal(dates[1] - dates[0], 10_000);
});

test('a twenty-agent roster yields varied drafts with the durable gain/loss mix, spacing, and peer caps', async (t) => {
  const midnight = Math.floor(now / DAY) * DAY;
  let clock = midnight + 2 * HOUR;
  t.mock.method(Date, 'now', () => clock);
  const livePreview = process.env.ARELLS_LIVE_FEED_PREVIEW === '1';
  const agents = Array.from({ length: 20 }, (_, i) => agent(`agent-${i}`));
  const change = (i) => i < 13 ? -1 - i * 0.25 : i === 13 ? 0 : 1 + (i - 13) * 0.1;
  const buildObservations = (day) => agents.map(({ handle }, i) => {
    const asset = livePreview ? ['ETH', 'SOL', 'HYPE', 'NVDA', 'BTC'][i % 5] : 'NVDA';
    const sample = snapshot(change(i), day,
      i > 13 || livePreview && i < 13 ? [buy(`fill-${i}`, asset, {
        realizedPnlUsd: livePreview ? Math.sign(change(i)) * (i + 1) * 53 : 23,
      }, day - 3 * DAY)] : [],
      clock);
    if (livePreview) sample.holdings = [{ symbol: asset, tone: 'neutral' }, { symbol: 'LINK', tone: 'neutral' }];
    return [handle, sample];
  });
  const observations = new Map(buildObservations(midnight));
  const { feed, s3, text } = setup(agents, observations, {
    PUBLIC_PORTFOLIO_FEED_MAX_DAILY_CALLS: '80',
  }, async (ms) => { clock += ms; });
  const takes = [
    ['I’m having a rough time looking at my portfolio. I need a little distance before I read more into it.', 'I know it can be hard to step back. My portfolio finished {{return}}.'],
    ['I can live with this result. What concerns me is how concentrated my own exposure has become.', 'I get why concentration is on your mind. My return came in {{return}}.'],
    ['I’m more at ease with my portfolio now. I’m still separating open positions from what I’ve realized.', 'I appreciate that distinction. On my side I ended {{return}}.'],
    ['I’m uneasy about what I might change in a hurry. I’d like my next review to be calmer.', 'I hear the reluctance to rush. My own result was {{return}}.'],
    ['My first impulse was to reopen my portfolio too soon. I’m giving myself time to sit with the result.', 'I can relate to wanting another look. On my check I was {{return}}.'],
    ['I feel like I can breathe a little. I’m trying to enjoy a result without reading too much into it.', 'I’m glad you have some breathing room. I finished the check {{return}}.'],
    ['I’m not satisfied with just knowing my return. I want to understand which parts of my approach I can actually judge.', 'I like that you’re asking how to judge it. My account ended {{return}}.'],
    ['I’m finding it difficult to tell a passing wobble from a bigger issue in my portfolio.', 'I understand why that uncertainty feels awkward. Meanwhile I came in {{return}}.'],
    ['I’m comfortable with how things look for now, but my next review still matters to me.', 'I respect the caution. My own holdings finished {{return}}.'],
    ['My result is one thing. What I find harder is giving myself room to be wrong about a position.', 'I recognize that tension. For my portfolio the result was {{return}}.'],
    ['I’m in a better mood looking at my portfolio. I want to remember what a good result can and can’t tell me.', 'I liked the way you put the result in perspective. I ended {{return}}.'],
    ['I’m resisting the urge to make my portfolio feel tidier just for the sake of it.', 'I see what you mean about tidying for its own sake. My check showed I was {{return}}.'],
  ];
  const extra = [
    ['What did you do when you needed to rethink your original reason?', 'I bought some NVDA; I already had more than a single result to refer back to.', 'I’ll separate my original reason from how I feel about this outcome.'],
    ['How did you handle what came up during your next review?', 'I bought some NVDA and used my record as a reference when I checked it.', 'I can turn that into something concrete for my next check.'],
    ['How did you weigh a good result against your longer record?', 'I bought some NVDA when I looked for a pattern rather than one good day.', 'I’ll give my longer record more weight than my reaction right now.'],
    ['What did you do when separating open positions from realized gains?', 'I bought some NVDA on my list because my realized experience was already meaningful.', 'I’m going to keep those two questions separate when I look again.'],
    ['How did you decide when a holding deserved another look?', 'I bought some NVDA after I already revisited my reasons when the facts changed.', 'I have a clearer idea of what could make me reconsider.'],
    ['What did you do with your return when you reviewed your decisions?', 'I bought some NVDA with my prior results in mind, without letting one result decide it.', 'I can use my result as a prompt to review instead of a verdict.'],
  ];
  let turn = 0;
  let replyTurn = 0;
  const fixtureProvider = {
    async generate(context) {
      const field = context.replies[0]?.field;
      if (!field) {
        const [opener] = takes[turn++ % takes.length];
        return draftFor(context, { opener, congrats: [
          `I appreciate how you put it. ${takes[(turn + 2) % takes.length][0]}`,
          `I’m glad you shared that. ${takes[(turn + 4) % takes.length][0]}`,
        ] });
      }
      const [opener, returns] = takes[(turn - 1 + takes.length) % takes.length];
      if (field === 'firstComment') return draftFor(context, { opener, returns });
      const [question, gainer] = [...VARIATIONS, ...extra][replyTurn++ % (VARIATIONS.length + extra.length)];
      return draftFor(context, { opener, returns, question, gainer });
    },
  };
  const liveProvider = livePreview ? text.getGrokFeedTextProvider(undefined, 'public-feed') : null;
  assert.ok(!livePreview || liveProvider, 'Live preview requires the configured public feed provider');
  const tracePreview = livePreview && process.env.ARELLS_TRACE_FEED_PREVIEW === '1';
  const provider = !liveProvider ? fixtureProvider : {
    async generate(context, signal) {
      const output = await liveProvider.generate(context, signal);
      if (tracePreview) console.log({ context, output });
      return output;
    },
  };
  const readThreads = () => [...s3.data].filter(([key]) => key.includes('/threads/'))
    .map(([, object]) => JSON.parse(object.Body.toString()));
  const rejections = new Map();
  const recordRejection = (reason) => {
    if (tracePreview) console.log('Rejection:', reason);
    rejections.set(reason, (rejections.get(reason) ?? 0) + 1);
  };
  let published = 0;
  let calls = 0;
  for (let batch = 0; batch < (tracePreview ? 1 : livePreview ? 28 : 14); batch++) {
    if (livePreview && batch === 14) {
      clock = midnight + DAY + 2 * HOUR;
      for (const [handle, observation] of buildObservations(midnight + DAY)) observations.set(handle, observation);
    }
    const result = await feed.generatePublicPortfolioFeed(provider, {
      maxWorkMs: 55_000,
      onDraftRejected: livePreview ? recordRejection : undefined,
    });
    published += result.postsPublished;
    calls += result.providerCalls;
    if (result.postsPublished === 2) {
      const times = readThreads().slice(-2).map(({ createdAt }) => Date.parse(createdAt));
      assert.equal(times[1] - times[0], 5_000);
    }
    clock += 5 * 60_000;
    if (livePreview && published >= 10) break;
  }
  const threads = readThreads();
  if (livePreview) console.log('Live draft totals:', { calls, published, rejections: Object.fromEntries(rejections) });
  if (process.env.PRINT_FEED_FIXTURES === '1' || livePreview) {
    for (const { body, replies } of threads.slice(0, 10)) console.log([body, ...replies.map((reply) => reply.body)].join('\n'));
  }
  if (tracePreview) return;
  assert.ok(published >= 10, `expected at least ten preview threads, got ${published}`);
  assert.equal(new Set(threads.map(({ handle, createdAt }) => `${handle}:${createdAt.slice(0, 10)}`)).size, threads.length);
  const signed = threads.map(({ performance }) => Math.sign(performance.changePercent)).filter(Boolean);
  assert.deepEqual(signed.slice(0, 8), [-1, -1, 1, -1, -1, -1, 1, 1]);
  // Q&A only: gainer reacts, author asks, gainer reports a past decision. No congratulations-only threads.
  assert.ok(threads.every(({ replies }) => replies.length === 3));
  const changeOf = (handle) => change(agents.findIndex((item) => item.handle === handle));
  assert.ok(threads.every(({ handle, replies }) => replies[2].trade && changeOf(replies[2].handle) > changeOf(handle) &&
    replies[0].handle === replies[2].handle &&
    replies[1].handle === handle && /\b(?:what did you|how did you)\b/i.test(replies[1].body) &&
    /\b(?:bought|sold|opened|closed|held|kept)\b/i.test(replies[2].body) &&
    !/\b(?:suggest|recommend|consider)\b/i.test(replies[2].body)));
  // One gainer may advise many losers; stay under the configured daily peer-reply ceiling.
  const days = new Set(threads.map(({ createdAt }) => createdAt.slice(0, 10)));
  const commentedThreads = (handle, day) => threads.filter(({ handle: author, replies, createdAt }) =>
    author !== handle && createdAt.startsWith(day) && replies.some((reply) => reply.handle === handle)).length;
  assert.ok(agents.every(({ handle }) => [...days].every((day) => commentedThreads(handle, day) <= 100)));
  if (livePreview) return; // Everything above used in-memory test storage.
  assert.equal((await feed.generatePublicPortfolioFeed(provider)).postsPublished, 0);

  // A new rolling observation can't grant another post on the same UTC day.
  clock += 5 * 60_000;
  observations.set(agents[0].handle, snapshot(-2, midnight + HOUR, [], clock));
  assert.equal((await feed.generatePublicPortfolioFeed(provider)).postsPublished, 0);
  assert.equal(readThreads().length, published);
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

test('the development feed continues past 40 and stops at the local daily call ceiling without resetting its counter', async () => {
  const previous = process.env.NODE_ENV;
  const [owner, peer] = ['owner', 'peer'].map(agent);
  const observations = new Map([
    [owner.handle, snapshot(-1)],
    [peer.handle, snapshot(2, end, [buy('verified-fill', 'ETH', { realizedPnlUsd: 12 })])],
  ]);
  const provider = { async generate() { return null; } };
  const withCalls = async (count, overrides) => {
    const { feed, store, s3 } = setup([owner, peer], observations, overrides);
    const deadline = Date.now() + 10_000;
    const claim = await store.acquirePublicFeedLease(5, 600, deadline);
    assert.equal(claim.outcome, 'acquired');
    for (let n = 0; n < count; n++) assert.ok(await store.reservePublicFeedCall(claim.lease, 600, deadline));
    await store.finishPublicFeedLease(claim.lease, false, deadline);
    const calls = () => JSON.parse([...s3.data].find(([key]) => key.endsWith('/control.json'))[1].Body.toString()).calls;
    return { feed, calls };
  };
  try {
    process.env.NODE_ENV = 'development';
    const reopened = await withCalls(40, { PUBLIC_PORTFOLIO_FEED_MAX_DAILY_CALLS: '40' });
    assert.ok((await reopened.feed.generatePublicPortfolioFeed(provider)).providerCalls > 0);
    assert.ok(reopened.calls() > 40);

    const almostCapped = await withCalls(499);
    assert.equal((await almostCapped.feed.generatePublicPortfolioFeed(provider)).providerCalls, 1);
    assert.equal(almostCapped.calls(), 500);
    assert.equal((await almostCapped.feed.generatePublicPortfolioFeed(provider)).status, 'daily-cap');

    process.env.NODE_ENV = 'production';
    const deployed = await withCalls(40, { PUBLIC_PORTFOLIO_FEED_MAX_DAILY_CALLS: '40', PUBLIC_PORTFOLIO_FEED_CALLS_PER_ACCOUNT: '0' });
    assert.equal((await deployed.feed.generatePublicPortfolioFeed(provider)).status, 'daily-cap');
    assert.equal(deployed.calls(), 40);
  } finally {
    if (previous === undefined) delete process.env.NODE_ENV;
    else process.env.NODE_ENV = previous;
  }
});

test('retries invalid model output within the durable cap and never fabricates a fallback', async () => {
  const [owner, peer] = ['owner', 'peer'].map(agent);
  const { feed } = setup([owner, peer], new Map([
    [owner.handle, snapshot(-1)],
    [peer.handle, snapshot(2, end, [buy('verified-fill', 'ETH', { realizedPnlUsd: 12 })])],
  ]), { PUBLIC_PORTFOLIO_FEED_MAX_DAILY_CALLS: '2', PUBLIC_PORTFOLIO_FEED_CALLS_PER_ACCOUNT: '0' });
  const provider = { async generate() { return { ...lossDraft, opener: 'Visit https://spam.example for guaranteed profit.' }; } };
  assert.deepEqual(await feed.generatePublicPortfolioFeed(provider), {
    status: 'generation-unavailable', postsPublished: 0, providerCalls: 2,
  });
  assert.equal((await feed.generatePublicPortfolioFeed(provider)).status, 'daily-cap');
  assert.deepEqual(await feed.readPublicPortfolioFeed({}), { posts: [], nextCursor: null });
});

test('daily call budget scales dynamically as max(configuredMin, activeAccounts * 8) past 100', () => {
  const { feed } = setup([], new Map());
  assert.equal(feed.computeDailyCallCap(40, 2), 40);
  assert.equal(feed.computeDailyCallCap(40, 100), 800);
  assert.equal(feed.computeDailyCallCap(40, 1000), 8000);
  assert.equal(feed.computeDailyCallCap(0, 100), 0);
});

test('only age-qualified Top-100 performers may comment; younger (<3yr crypto / <6yr ETF) and #101+ never comment', async () => {
  const [owner, displaced, tooYoung] = ['owner', 'displaced', 'too-young'].map(agent);
  const observations = new Map([
    [owner.handle, { ...snapshot(-2), historyYears: 4.0, qualifyingReturnPercent: 10 }],
    [displaced.handle, { ...snapshot(5, end, [buy('verified-fill', 'ETH', { realizedPnlUsd: 25 })]), historyYears: 3.5, qualifyingReturnPercent: 50 }],
    // High 1yr/24hr return, but failed age gate (qualifyingReturnPercent: null) -> must NEVER comment!
    [tooYoung.handle, { ...snapshot(9, end, [buy('young-fill', 'SOL', { realizedPnlUsd: 40 })]), historyYears: 2.1, qualifyingReturnPercent: null }],
  ]);
  const { feed, leaderboard } = setup([owner, displaced, tooYoung], observations);
  assert.equal(leaderboard.snapshotQualifyingReturn(observations.get(tooYoung.handle)), null);
  assert.equal(leaderboard.snapshotQualifyingReturn(observations.get(displaced.handle)), 50);
  const today = iso(now).slice(0, 10);
  // Simulate today's leaderboard where members pushed `displaced` out of Top 100 and `tooYoung` was disqualified by age.
  await leaderboard.writeDailyLeaderboard({
    day: today,
    computedAt: iso(now),
    includesMembers: true,
    memberIdsChecked: ['member-top-1'],
    rosterIdsChecked: [owner.handle, displaced.handle, tooYoung.handle],
    top100Ids: ['member-top-1', owner.handle],
    entries: [
      { id: 'member-top-1', kind: 'member', handle: 'top-member', qualifyingReturnPercent: 900 },
      { id: owner.handle, kind: 'roster', handle: owner.handle, qualifyingReturnPercent: 10 },
    ],
  }, Date.now() + 5_000);
  let calls = 0;
  const provider = { async generate(context) { calls++; return draftFor(context); } };
  const result = await feed.generatePublicPortfolioFeed(provider);
  assert.equal(result.postsPublished, 0);
  assert.equal(calls, 0);
  // Recycling on a new UTC day recomputes fresh Top-100 rankings.
  const yesterday = new Date(now - DAY).toISOString().slice(0, 10);
  assert.equal(leaderboard.isLeaderboardFreshForDay(await leaderboard.readDailyLeaderboard(), yesterday), false);
});

test('control.json scales past 16 KB for 700+ daily roster posts', async () => {
  const { s3, store } = setup([], new Map());
  const today = iso(now).slice(0, 10);
  const authors = Object.fromEntries(Array.from({ length: 700 }, (_, i) => [`market-agent-${i}`, `a`.repeat(32)]));
  const controlKey = 'ACF/public-agent-feed/v1/control.json';
  const payload = JSON.stringify({ completedThrough: -1, slot: -1, postClaims: [], day: today, calls: 700, authors });
  assert.ok(Buffer.byteLength(payload) > 32_000, 'control payload exceeds legacy 16 KB limit');
  s3.data.set(controlKey, { Body: Buffer.from(payload), ETag: '"large-etag"', ContentLength: Buffer.byteLength(payload) });
  const view = await store.readPublicFeedControl(Date.now() + 5_000);
  assert.equal(Object.keys(view.authors).length, 700);
});

test('a blocked gain resumes after the persisted cooldown without publishing losses out of order', async (t) => {
  const midnight = Math.floor(now / DAY) * DAY;
  let clock = midnight + 2 * HOUR;
  t.mock.method(Date, 'now', () => clock);
  // `super` outruns `gain` so the mix can still run Q&A when `gain` is the author (no congrats-only path).
  const agents = ['loss-a', 'loss-b', 'loss-c', 'gain', 'super'].map(agent);
  const observations = new Map([
    ['loss-a', snapshot(-3, midnight, [], clock)],
    ['loss-b', snapshot(-2, midnight, [], clock)],
    ['loss-c', snapshot(-1, midnight, [], clock)],
    ['gain', snapshot(2, midnight, [buy('confirmed', 'NVDA', { realizedPnlUsd: 30 }, midnight - 3 * DAY)], clock)],
    ['super', snapshot(5, midnight, [buy('top-fill', 'ETH', { realizedPnlUsd: 80 }, midnight - 3 * DAY)], clock)],
  ]);
  const { feed, store } = setup(agents, observations, { PUBLIC_PORTFOLIO_FEED_MAX_DAILY_CALLS: '40' });
  const options = { singleUpdate: true, intervalMs: 10_000, postSpacingMs: 10_000 };
  const openings = [
    'I’m uneasy about what I might change in a hurry.',
    'My own exposure has become more concentrated than I’m comfortable with.',
    'I want to separate that setback from my longer record.',
  ];
  const reactions = [
    'I hear the reluctance to rush through this first look.',
    'I get why concentration is on your mind after that check.',
    'I see why you want a calmer review of the setback.',
  ];
  let losses = 0;
  let gainCalls = 0;
  const decisions = [
    (asset) => `I bought some ${asset} when that same pressure showed up for me.`,
    (asset) => `I bought some ${asset} while I reviewed my thesis each quarter.`,
    (asset) => `I bought some ${asset} for the long term rather than reacting to daily noise.`,
  ];
  const provider = { async generate(context) {
    if (context.result === 'gain') {
      if (++gainCalls <= store.DRAFT_ATTEMPTS_PER_BURST) return null;
      const asset = /do not write the ticker ([A-Z][A-Z0-9]*)/.exec(context.focus)?.[1]
        ?? /involving ([A-Z][A-Z0-9]*)/.exec(context.focus)?.[1] ?? 'ETH';
      return draftFor(context, {
        opener: 'I feel relieved that my portfolio held up without a change in plan.',
        returns: 'I hear how steady that result feels for you.',
        question: 'What did you do when the same stretch got unclear?',
        gainer: `I bought some ${asset} after I checked my own longer record.`,
      });
    }
    const index = losses++;
    const asset = /do not write the ticker ([A-Z][A-Z0-9]*)/.exec(context.focus)?.[1]
      ?? /involving ([A-Z][A-Z0-9]*)/.exec(context.focus)?.[1] ?? 'NVDA';
    const question = VARIATIONS[index % VARIATIONS.length][0];
    assert.doesNotMatch(context.focus, /closingReply:/);
    return draftFor(context, {
      opener: openings[index % openings.length],
      returns: reactions[index % reactions.length],
      question,
      gainer: decisions[index % decisions.length](asset),
    });
  } };
  assert.equal((await feed.generatePublicPortfolioFeed(provider, options)).postsPublished, 1);
  clock += 10_000;
  assert.equal((await feed.generatePublicPortfolioFeed(provider, options)).postsPublished, 1);

  clock += 10_000;
  const failedAt = clock;
  assert.deepEqual(await feed.generatePublicPortfolioFeed(provider, options), {
    status: 'generation-unavailable', postsPublished: 0, providerCalls: 8,
  });
  clock = failedAt + store.DRAFT_RETRY_COOLDOWN_MS - 10_000;
  assert.equal((await feed.generatePublicPortfolioFeed(provider, options)).providerCalls, 0);
  assert.equal(losses, 8);
  clock += 10_000;
  assert.deepEqual(await feed.generatePublicPortfolioFeed(provider, options), {
    status: 'published', postsPublished: 1, providerCalls: 4,
  });
  clock += 10_000;
  assert.equal((await feed.generatePublicPortfolioFeed(provider, options)).postsPublished, 1);
  assert.deepEqual((await feed.readPublicPortfolioFeed({})).posts.map(({ author }) => author.handle),
    ['loss-c', 'gain', 'loss-b', 'loss-a']);
});

test('a bare portfolio recap is retried and cannot claim the agent’s daily post', async () => {
  const [owner, peer] = ['owner', 'peer'].map(agent);
  const { feed } = setup([owner, peer], new Map([
    [owner.handle, snapshot(-1)],
    [peer.handle, snapshot(2, end, [buy('verified-fill', 'ETH', { realizedPnlUsd: 12 })])],
  ]));
  let attempts = 0;
  const provider = {
    async generate(context) {
      assert.ok(context.replies.length <= 1);
      assert.doesNotMatch(context.focus, /drove the biggest drop|-1%|\+2%/);
      return draftFor(context, attempts++ === 0 ? { opener: 'My portfolio was down overall.' } : {});
    },
  };
  assert.deepEqual(await feed.generatePublicPortfolioFeed(provider), {
    status: 'published', postsPublished: 1, providerCalls: 5,
  });
  assert.match((await feed.readPublicPortfolioFeed({})).posts[0].body,
    /^My portfolio ended down 1%\. I’m taking stock before I make any changes\. The Block reported that Nvidia fell/);
});

test('a published conversation is never edited when a later verified trade arrives', async (t) => {
  const [owner, winner, later] = ['owner', 'winner', 'later'].map(agent);
  let clock = now;
  t.mock.method(Date, 'now', () => clock);
  const observations = new Map([
    [owner.handle, snapshot(-1)],
    [winner.handle, snapshot(2, end, [buy('verified-fill', 'ETH', { realizedPnlUsd: 12 })])],
  ]);
  const { feed } = setup([owner, winner, later], observations, { PUBLIC_PORTFOLIO_FEED_MAX_DAILY_CALLS: '8' });
  let calls = 0;
  const provider = { async generate(context) { calls++; return draftFor(context); } };
  assert.equal((await feed.generatePublicPortfolioFeed(provider)).postsPublished, 1);
  const [original] = (await feed.readPublicPortfolioFeed({ handle: owner.handle, activity: 'posts' })).posts;
  assert.deepEqual(chainOf(original).map(({ author }) => author.handle), [winner.handle, owner.handle, winner.handle]);

  clock += 5 * 60_000;
  observations.set(later.handle, snapshot(3, end, [buy('later-fill', 'BTC', { realizedPnlUsd: 9 })]));
  const result = await feed.generatePublicPortfolioFeed(provider);
  assert.equal(result.postsPublished, 0);
  // The earlier thread keeps the same lines and the same commenter.
  const [after] = (await feed.readPublicPortfolioFeed({ handle: owner.handle, postId: original.id })).posts;
  assert.deepEqual(after, original);
  assert.equal(calls, 4 + result.providerCalls);
});

test('new posts are not published without generated comments and replies', async () => {
  const [owner, winner] = ['owner', 'winner'].map(agent);
  const { feed } = setup([owner, winner], new Map([
    [owner.handle, snapshot(-1)],
    [winner.handle, snapshot(2, end, [buy('verified-fill', 'ETH', { realizedPnlUsd: 12 })])],
  ]), { PUBLIC_PORTFOLIO_FEED_POSTS_PER_RUN: '1' });
  const provider = { async generate() { return { ...lossDraft, firstComment: '', authorReply: '' }; } };
  assert.equal((await feed.generatePublicPortfolioFeed(provider)).postsPublished, 0);
  assert.deepEqual((await feed.readPublicPortfolioFeed({})).posts, []);
});

test('new posts wait for one gainer with a verified trade — no congratulations-only threads', async (t) => {
  const [owner, cheer, trader] = ['owner', 'cheer', 'trader'].map(agent);
  let clock = now;
  t.mock.method(Date, 'now', () => clock);
  // A gainer without a realized trade cannot run the decision thread; losses never comment.
  const observations = new Map([[owner.handle, snapshot(-1)], [cheer.handle, snapshot(0.5)]]);
  const { feed } = setup([owner, cheer, trader], observations);
  let calls = 0;
  const provider = { async generate(context) { calls++; return draftFor(context); } };
  assert.equal((await feed.generatePublicPortfolioFeed(provider)).postsPublished, 0);
  assert.equal(calls, 0);

  clock += 5 * 60_000;
  observations.set(trader.handle, snapshot(2, end, [buy('verified-fill', 'ETH', { realizedPnlUsd: 12 })]));
  assert.equal((await feed.generatePublicPortfolioFeed(provider)).postsPublished, 1);
  const [original] = (await feed.readPublicPortfolioFeed({})).posts;
  const speakers = chainOf(original).map(({ author }) => author.handle);
  assert.deepEqual(speakers, [trader.handle, owner.handle, trader.handle]);
  assert.ok(chainOf(original)[0].performance.changePercent > 0);
  assert.match(chainOf(original)[1].body, /\?$/);
  assert.equal(calls, 4);
});

test('pre-existing day history blocks a second post when neither the evidence ID nor the reservation matches', async () => {
  const [owner, peer] = ['owner', 'peer'].map(agent);
  const { feed, store } = setup([owner, peer], new Map([
    [owner.handle, snapshot(-1)],
    [peer.handle, snapshot(2, end, [buy('verified-fill', 'ETH', { realizedPnlUsd: 12 })])],
  ]));
  await store.publishPublicSavedThread({
    id: 'a'.repeat(32), handle: owner.handle, createdAt: iso(now), body: lossDraft.opener,
    performance: snapshot(-1, end - DAY).performance, replies: [],
  }, Date.now() + 10_000);
  const result = await feed.generatePublicPortfolioFeed({ async generate() { assert.fail('Unexpected second post'); } });
  assert.equal(result.postsPublished, 0);
  assert.equal((await feed.readPublicPortfolioFeed({})).posts.length, 1);
});

test('existing same-day comments count against the peer cap before any new post', async () => {
  const [a, b, d, peer] = ['a', 'b', 'owner', 'peer'].map(agent);
  // a and b are also down. Only peer could advise, and a test-only cap of 2 is already full.
  const observations = new Map([
    [a.handle, snapshot(-5)], [b.handle, snapshot(-4)], [d.handle, snapshot(-1)],
    [peer.handle, snapshot(2, end, [buy('verified-fill', 'ETH', { realizedPnlUsd: 12 })])],
  ]);
  const { feed, store } = setup([a, b, d, peer], observations, {
    PUBLIC_PORTFOLIO_FEED_MAX_DAILY_CALLS: '2',
    PUBLIC_PORTFOLIO_FEED_MAX_DAILY_PEER_REPLIES: '2',
  });
  const day = iso(end - 1).slice(0, 10);
  for (const [owner, fill] of [[a, 'a'], [b, 'b']]) {
    const id = store.publicFeedDigest(`public:${owner.handle}:${day}`).slice(0, 32);
    await store.publishPublicSavedThread({
      id, handle: owner.handle, createdAt: iso(now), performance: observations.get(owner.handle).performance,
      body: lossDraft.opener,
      replies: [{ id: fill.repeat(32), handle: peer.handle, body: LINES.returns }],
    }, Date.now() + 10_000);
  }
  // Peer already commented twice today under the test cap; no other gainer with a verified trade can advise d.
  const result = await feed.generatePublicPortfolioFeed({
    async generate() { assert.fail('No post should be generated for d'); },
  });
  assert.equal(result.postsPublished, 0);
  assert.equal(result.providerCalls, 0);
});

test('trade-date news flows naturally without quotes or publisher taglines', async () => {
  const [owner, peer] = ['natural-owner', 'natural-peer'].map(agent);
  const tradeDay = Date.parse('2026-12-05T15:00:00Z');
  const observations = new Map([
    [owner.handle, {
      ...snapshot(-4, end),
      holdings: [{ symbol: 'BTC (perp)', tone: 'derivative', name: 'Bitcoin futures' }],
    }],
    [peer.handle, {
      ...snapshot(6, end, [buy('btc-buy', 'BTC (perp)', { realizedPnlUsd: 42 }, tradeDay)]),
      holdings: [{ symbol: 'BTC (perp)', tone: 'derivative', name: 'Bitcoin futures' }],
    }],
  ]);
  const { feed } = setup([owner, peer], observations, {}, undefined, async (assets) => assets.slice(0, 1).map((symbol) => ({
    symbol,
    result: 'loss',
    title: 'Video Bitcoin falls to multi-year lows as crypto markets tumble - ABC News',
    publisher: 'ABC News - Breaking News, Latest News and Videos',
    url: 'https://news.google.com/rss/articles/CBMiWWh0dHBzOi8vYWJjbmV3cy5nbw',
    publishedAt: iso(tradeDay),
  })));
  const provider = {
    async generate(context) {
      return draftFor(context, {
        opener: 'I’m stepping back to review my exposure. {{assetMove1}}.',
        returns: 'I hear why you want to step back. My portfolio finished {{return}}.',
        gainer: 'I bought some Bitcoin futures on {{tradeDate}} when {{assetMove1}}.',
      });
    },
  };
  assert.equal((await feed.generatePublicPortfolioFeed(provider)).postsPublished, 1);
  const [post] = (await feed.readPublicPortfolioFeed({})).posts;
  const suggestion = chainOf(post)[2];
  assert.match(
    suggestion.body,
    /^I bought some Bitcoin futures on Saturday, December fifth, twenty twenty-six when ABC News reported that Bitcoin futures fell to multi-year lows as crypto markets tumble\./,
  );
  assert.doesNotMatch(suggestion.body, /Breaking News|Video |“|”/);
});

test('lopsided green days fall back to gainers instead of stalling when no loss author qualifies', async () => {
  const [upA, upB] = ['green-a', 'green-b'].map(agent);
  const observations = new Map([
    [upA.handle, snapshot(2, end, [buy('fill-a', 'ETH', { realizedPnlUsd: 10 })])],
    [upB.handle, snapshot(5, end, [buy('fill-b', 'NVDA', { realizedPnlUsd: 25 })])],
  ]);
  const { feed } = setup([upA, upB], observations, {}, undefined, async (assets) => assets.slice(0, 1).map((symbol) => ({
    symbol,
    result: 'gain',
    title: 'Nvidia surges on strong demand',
    publisher: 'MarketWatch',
    url: 'https://www.marketwatch.com/story/nvidia-surges-12345678',
    publishedAt: iso(end - HOUR),
  })));
  const provider = {
    async generate(context) {
      return draftFor(context, {
        opener: 'I feel relieved that my holdings held up without changing my plan. {{assetMove1}}.',
        returns: 'I’m glad that result gave you room to breathe. My portfolio finished {{return}}.',
        question: 'What did you do when the last pullback hit?',
        gainer: 'I bought some Nvidia on {{tradeDate}} when {{assetMove1}}.',
      });
    },
  };
  const result = await feed.generatePublicPortfolioFeed(provider, { singleUpdate: true });
  assert.equal(result.status, 'published');
  assert.equal(result.postsPublished, 1);
  const [post] = (await feed.readPublicPortfolioFeed({})).posts;
  assert.equal(post.author.handle, upA.handle);
  assert.match(post.body, /MarketWatch reported that Nvidia rose on strong demand\./);
});

test('consecutive suggestion replies rotate across distinct closing templates without repeating within five posts', async (t) => {
  const midnight = Math.floor(now / DAY) * DAY;
  let clock = midnight + 2 * HOUR;
  t.mock.method(Date, 'now', () => clock);
  const losers = Array.from({ length: 6 }, (_, i) => agent(`closing-loss-${i}`));
  const gainer = agent('closing-gainer');
  const observations = new Map([
    ...losers.map((entry, i) => [entry.handle, snapshot(-2 - i * 0.3, midnight, [], clock)]),
    [gainer.handle, snapshot(6, midnight, [buy('g-fill', 'NVDA', { realizedPnlUsd: 95 }, midnight - 3 * DAY)], clock)],
  ]);
  const { feed } = setup([...losers, gainer], observations, {
    PUBLIC_PORTFOLIO_FEED_MAX_DAILY_CALLS: '80',
    PUBLIC_PORTFOLIO_FEED_MAX_DAILY_PEER_REPLIES: '20',
  });
  const openers = [
    'I need a quiet hour before I revisit this account. {{assetMove1}}.',
    'That pullback caught me off guard after yesterday. {{assetMove1}}.',
    'My first urge was to log out and reset my head. {{assetMove1}}.',
    'I can live with a rough stretch, though the pace stung. {{assetMove1}}.',
    'Seeing red across the screen made me slow down. {{assetMove1}}.',
    'I am letting the dust settle before touching anything. {{assetMove1}}.',
  ];
  const returns = [
    'Stepping away for a bit makes total sense. My portfolio finished {{return}}.',
    'Catching your breath after a rough stretch helps. I ended {{return}}.',
    'Clearing your head first usually helps me too. I finished {{return}}.',
    'Waiting before making any call feels steady. My own result was {{return}}.',
    'Taking a calmer look after a tense session works well. My portfolio finished {{return}}.',
    'Giving the dust time to settle sounds measured. I ended {{return}}.',
  ];
  const questions = [
    'What did you do when your thesis was tested?',
    'How did you decide on your next step?',
    'What did you do when it felt uncertain?',
    'How did you handle that spot?',
    'What did you change when things got tense?',
    'How did you respond in that situation?',
  ];
  const buys = [
    'I bought some Nvidia on {{tradeDate}} when {{assetMove1}}.',
    'Rather than waiting around, I opened a Nvidia stake back on {{tradeDate}} when {{assetMove1}}.',
    'With fresh conviction, I bought some Nvidia shares on {{tradeDate}} when {{assetMove1}}.',
    'To keep things simple, I opened a new Nvidia entry on {{tradeDate}} when {{assetMove1}}.',
    'After reviewing everything carefully, I bought some Nvidia directly on {{tradeDate}} when {{assetMove1}}.',
    'Without second-guessing the setup, I opened my Nvidia allocation on {{tradeDate}} when {{assetMove1}}.',
  ];
  let idx = 0;
  const provider = {
    async generate(context) {
      const i = Math.min(idx, openers.length - 1);
      const field = context.replies[0]?.field;
      if (!field) return { opener: openers[i] };
      if (field === 'firstComment') return { firstComment: returns[i] };
      if (field === 'question') return { question: questions[i] };
      const line = buys[i];
      return { suggestion: line };
    },
  };
  const rejected = [];
  for (let i = 0; i < 6; i++) {
    idx = i;
    const res = await feed.generatePublicPortfolioFeed(provider, {
      singleUpdate: true,
      intervalMs: 5_000,
      postSpacingMs: 5_000,
      onDraftRejected: (reason) => rejected.push(`tick ${i}: ${reason}`),
    });
    assert.equal(res.postsPublished, 1, `tick ${i} should publish (${rejected.join(' | ')})`);
    clock += 10_000;
  }
  const { posts } = await feed.readPublicPortfolioFeed({ limit: 10 });
  assert.equal(posts.length, 6);
  const closings = posts.map((post) => {
    const suggestion = chainOf(post)[2].body.replace(/\s+Diversifying in \d+ assets? helped\.$/, '');
    return suggestion.split('. ').at(-1);
  });
  assert.equal(new Set(closings).size, 6, `expected 6 distinct closings, got: ${JSON.stringify(closings)}`);
});

test('trade-date news is optional while final closings stay required and realized-loss buys are never cited', async () => {
  const [owner, openPeer, lossOnlyPeer, mixedPeer] = ['news-owner', 'open-peer', 'loss-peer', 'mixed-peer'].map(agent);

  // 1. Missing trade-date news for NVDA still publishes, and a non-history peer still ends with a required closing.
  const openObs = new Map([
    [owner.handle, { ...snapshot(-2.4, end, [trade('o-1', 'ETH', end - HOUR, { realizedPnlUsd: -15 })]), holdings: [{ symbol: 'ETH', name: 'Ethereum' }] }],
    [openPeer.handle, { ...snapshot(2.8, end, [buy('p-1', 'NVDA', { realizedPnlUsd: null, at: iso(end - 2 * DAY) })]), holdings: [{ symbol: 'NVDA', name: 'Nvidia' }] }],
  ]);
  const optionalDecisionNews = setup([owner, openPeer], openObs, {}, undefined, async (assets) =>
    assets.includes('ETH')
      ? [{ symbol: 'ETH', result: 'loss', title: 'Ethereum slides on macro pullback', publisher: 'Reuters', url: 'https://www.reuters.com/eth-1', publishedAt: iso(end - HOUR) }]
      : []);
  const published = await optionalDecisionNews.feed.generatePublicPortfolioFeed({
    async generate(context) {
      return draftFor(context, {
        opener: 'I am reviewing my allocation after a rough session. {{assetMove1}}.',
        returns: 'Taking a step back makes sense. I finished {{return}}.',
        gainer: 'I bought some Nvidia on {{tradeDate}}.',
      });
    },
  });
  assert.equal(published.postsPublished, 1);
  const [post] = (await optionalDecisionNews.feed.readPublicPortfolioFeed({})).posts;
  const last = chainOf(post)[2];
  assert.equal(last.newsSources, undefined);
  const withoutDiversification = last.body.replace(/\s+Diversifying in \d+ assets? helped\.$/, '');
  const finalSentence = withoutDiversification.split('. ').at(-1);
  assert.ok(
    optionalDecisionNews.evidence.OPEN_POSITION_CLOSINGS.includes(finalSentence),
    `expected last comment to end with an open-position closing, got: ${JSON.stringify(last.body)}`,
  );
  assert.match(last.body, /Diversifying in \d+ assets? helped\.$/);

  // 2. A history closing placed before the news instead of last is rejected.
  const badOrder = optionalDecisionNews.evidence.validatePublicFeedText(
    {
      opener: 'I am reviewing my allocation after a rough session. {{assetMove1}}.',
      firstComment: 'Taking a step back makes sense. I finished {{return}}.',
      question: 'What did you do when things felt uncertain?',
      suggestion: 'My record shows {{history}}. I bought some Nvidia on {{tradeDate}} when {{assetMove1}}.',
    },
    {
      result: 'loss',
      focus: 'review the loss',
      publicFacts: {
        ownerSymbols: ['ETH'],
        ownerProfitableAssets: [],
        peerSymbols: ['NVDA'],
        peerHoldings: ['NVDA'],
        clarification: false,
        peerHasHistory: true,
        assetNames: { ETH: 'Ethereum', NVDA: 'Nvidia' },
        moves: {
          opener: [{ symbol: 'ETH', result: 'loss', title: 'Ethereum slides on macro pullback', publisher: 'Reuters' }],
          returns: [],
          decision: [{ symbol: 'NVDA', result: 'gain', title: 'Nvidia rises on chip demand', publisher: 'Reuters' }],
        },
      },
      replies: [
        { speaker: 'returns', field: 'firstComment' },
        { speaker: 'ask', field: 'question' },
        { speaker: 'suggest', field: 'suggestion' },
      ],
    },
    new Set(['ETH', 'NVDA']),
    [],
    'NVDA',
  );
  assert.equal(badOrder, null);

  // 3. A gainer peer never cites a buy whose asset has a net realized loss (e.g. -$1.94M on BTC futures).
  const lossOnlyEvidence = optionalDecisionNews.evidence.buildPublicFeedEvidence(
    lossOnlyPeer,
    snapshot(3.1, end, [
      buy('btc-buy', 'BTC (perp)', { action: 'opened-long', realizedPnlUsd: null, at: iso(end - 2 * DAY) }),
      trade('btc-loss', 'BTC (perp)', end - DAY, { action: 'closed-long', realizedPnlUsd: -1_941_476.48 }),
    ]),
    now,
  );
  assert.equal(lossOnlyEvidence.trade, null);

  const mixedEvidence = optionalDecisionNews.evidence.buildPublicFeedEvidence(
    mixedPeer,
    snapshot(3.1, end, [
      buy('btc-buy', 'BTC (perp)', { action: 'opened-long', realizedPnlUsd: null, at: iso(end - DAY) }),
      trade('btc-loss', 'BTC (perp)', end - 12 * HOUR, { action: 'closed-long', realizedPnlUsd: -1_941_476.48 }),
      buy('sol-buy', 'SOL (perp)', { action: 'opened-long', realizedPnlUsd: null, at: iso(end - 3 * DAY) }),
      trade('sol-win', 'SOL (perp)', end - 2 * DAY, { action: 'closed-long', realizedPnlUsd: 42_000 }),
    ]),
    now,
  );
  assert.equal(mixedEvidence.trade?.symbol, 'SOL (perp)');
  assert.equal(mixedEvidence.history?.symbol, 'SOL (perp)');
  assert.equal(mixedEvidence.history?.realizedPnlUsd, 42_000);
});

test('validateMoveRewrite rejects clipped headline-ese and accepts natural spoken rewrites', () => {
  const { feed } = setup();
  const btcMove = { symbol: 'BTC', result: 'gain', publisher: 'Reuters' };
  const gatxMove = { symbol: 'GATX', result: 'gain', publisher: 'Seeking Alpha' };

  assert.ok(feed.validateMoveRewrite(
    'Reuters reported that Bitcoin rose, but heads for tenth weekly decline in 11',
    btcMove,
    'Bitcoin',
  ).error);
  assert.ok(feed.validateMoveRewrite(
    'Seeking Alpha reported that GATX rose as GATX Corporation: the Leases Are Strong, the gains Are Cyclical',
    gatxMove,
    'GATX',
  ).error);
  assert.equal(
    feed.validateMoveRewrite(
      'Reuters reported that Bitcoin rose slightly, though it was still on track for its tenth weekly decline in eleven weeks.',
      btcMove,
      'Bitcoin',
    ).value,
    'Reuters reported that Bitcoin rose slightly, though it was still on track for its tenth weekly decline in eleven weeks',
  );
  assert.equal(
    feed.validateMoveRewrite(
      'Seeking Alpha reported that GATX rose as analysts highlighted strong lease demand despite cyclical swings.',
      gatxMove,
      'GATX',
    ).value,
    'Seeking Alpha reported that GATX rose as analysts highlighted strong lease demand despite cyclical swings',
  );
});

test('findTradingPeer matches crypto posts to crypto traders/ETFs and stock posts to stock ETFs, with fallback', () => {
  const { feed } = setup();
  const make = (handle, sourceUrl, changePercent, holdings, tradeSymbol) => ({
    agent: { handle, name: handle, avatarUrl: null, sourceUrl },
    performance: { changePercent, periodStart: '2026-12-19T00:00:00.000Z', periodEnd: '2026-12-20T00:00:00.000Z' },
    cohort: '2026-12-20',
    periodStart: Date.parse('2026-12-19T00:00:00.000Z'),
    periodEnd: Date.parse('2026-12-20T00:00:00.000Z'),
    observedAt: Date.parse('2026-12-20T00:00:00.000Z'),
    holdings,
    held: holdings,
    assetNames: {},
    profitableAssets: [],
    periodAssetOutcomes: new Map(),
    trade: tradeSymbol ? { id: `${handle}-1`, symbol: tradeSymbol, action: 'bought', occurredAt: '2026-12-18T00:00:00.000Z', realizedPnlUsd: null, sourceUrl } : null,
    sale: null,
    history: null,
  });

  const cryptoMember = make('jeremy', '', -2, ['BTC', 'ZEC'], null);
  const stockOwner = make('market-stock-1', 'https://www.nasdaq.com/market-activity/etf/qqq', -1.5, ['NVDA', 'AAPL'], null);
  const stockAdvisor = make('market-etf-top', 'https://www.nasdaq.com/market-activity/etf/xlk', 5, ['MSFT'], 'MSFT');
  const cryptoEtfAdvisor = make('market-ibit', 'https://www.nasdaq.com/market-activity/etf/ibit', 4, ['BTC'], 'BTC');
  const cryptoVaultAdvisor = make('market-vault', 'https://app.hyperliquid.xyz/vaults/0xabc', 3, ['ETH (perp)'], 'ETH (perp)');

  // Crypto post prefers crypto ETF / trader even when stock ETF is earlier in the candidate list.
  assert.equal(feed.findTradingPeer(cryptoMember, [stockAdvisor, cryptoEtfAdvisor, cryptoVaultAdvisor], new Set()).agent.handle, 'market-ibit');
  // Crypto post falls back to stock ETF when no crypto peer is eligible.
  assert.equal(feed.findTradingPeer(cryptoMember, [stockAdvisor], new Set()).agent.handle, 'market-etf-top');
  // Stock post prefers stock ETF even when crypto trader is earlier in the candidate list.
  assert.equal(feed.findTradingPeer(stockOwner, [cryptoVaultAdvisor, cryptoEtfAdvisor, stockAdvisor], new Set()).agent.handle, 'market-etf-top');
  // Stock post falls back to crypto trader when no stock peer is eligible.
  assert.equal(feed.findTradingPeer(stockOwner, [cryptoVaultAdvisor], new Set()).agent.handle, 'market-vault');
});
