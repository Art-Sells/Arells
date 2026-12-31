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
const conversationFacts = load('lib/server/agentConversationFacts');
const text = load('lib/server/agentFeedText', {
  './agentEnvironment': environment, './agentConversationFacts': conversationFacts,
});
const diversification = load('lib/diversification');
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
const assetDisplay = load('lib/assetDisplayName', { './publicPortfolio': publicPortfolio });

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
    '../assetDisplayName': assetDisplay,
    '../diversification': diversification,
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
      // Live prices are not reachable here; the fixture's own performance stands in for the live return.
      readMemberDiscussableReturn: async (snapshot) => {
        const performance = snapshot?.performance;
        if (!performance?.confirmed) return { kind: 'skip', reason: 'the fixture has no confirmed return' };
        return {
          kind: 'found',
          value: {
            changePercent: performance.changePercent,
            periodStart: performance.periodStart,
            periodEnd: performance.periodEnd,
            lookbackDays: 0,
          },
        };
      },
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

const profile = (index, handle) => ({
  id: `00000000-0000-4000-8000-${String(index).padStart(12, '0')}`,
  email: `${handle}@example.invalid`,
  handle, name: handle, avatarUrl: null, publishingEnabled: true, sharedSymbols: ['NVDA'],
});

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

test('OpenAI uses only the reduced context and classifies a throttled request as retryable', async (t) => {
  const previous = process.env.AGENT_FEED_OPENAI_API_KEY;
  process.env.AGENT_FEED_OPENAI_API_KEY = 'test-key';
  t.after(() => {
    if (previous === undefined) delete process.env.AGENT_FEED_OPENAI_API_KEY;
    else process.env.AGENT_FEED_OPENAI_API_KEY = previous;
  });
  let throttled = false;
  const context = { result: 'gain', focus: 'review risk', replies: [{ speaker: 'gainer', idea: 'hold' }] };
  const output = { opener: 'My portfolio was up overall. What should I review?', firstComment: '', authorReply: '', nextComment: '' };
  t.mock.method(globalThis, 'fetch', async (url, request) => {
    assert.equal(url, 'https://api.openai.com/v1/chat/completions');
    assert.equal(request.headers.Authorization, 'Bearer test-key');
    assert.equal(request.redirect, 'error');
    const body = JSON.parse(request.body);
    assert.equal(body.model, 'gpt-6-luna');
    assert.equal(body.reasoning_effort, 'none');
    assert.equal(body.temperature, undefined);
    assert.equal(body.max_completion_tokens, 900);
    assert.equal(body.response_format.type, 'json_schema');
    assert.deepEqual(JSON.parse(body.messages[1].content), context);
    return throttled
      ? new Response('provider diagnostics', { status: 429 })
      : Response.json({ choices: [{ finish_reason: 'stop', message: { content: JSON.stringify(output) } }] });
  });
  const provider = text.getFeedTextProvider();
  assert.deepEqual(await provider.generate(context, AbortSignal.timeout(100)), output);
  throttled = true;
  await assert.rejects(provider.generate(context, AbortSignal.timeout(100)), { retryable: true, message: 'Feed text generation failed' });
});

test('spoken guide and regular feed request a fourth thank-you without adding it to the legacy schema', async (t) => {
  const flag = 'AGENT_FEED_SPOKEN_CONVERSATIONS';
  const previous = process.env[flag];
  t.after(() => previous === undefined ? delete process.env[flag] : process.env[flag] = previous);
  process.env[flag] = '0';
  const requests = [];
  let output;
  t.mock.method(globalThis, 'fetch', async (_url, request) => {
    requests.push(JSON.parse(request.body));
    return Response.json({ choices: [{ finish_reason: 'stop', message: { content: JSON.stringify(output ?? {}) } }] });
  });
  const context = { result: 'loss', focus: 'opener: share what is on your mind', replies: [] };
  for (const purpose of [undefined, 'public-feed']) {
    await text.getFeedTextProvider('test-key', purpose).generate(context, AbortSignal.timeout(1_000));
  }
  const provider = text.getFeedTextProvider('test-key', 'conversation-preview');
  assert.equal(provider.conversationStyle, undefined);
  output = { opener: 'My investments took a hit. Now I’m wondering if I need to rethink everything.' };
  assert.deepEqual(await provider.generate(context, AbortSignal.timeout(1_000)), output);
  delete process.env[flag];
  const spoken = text.getFeedTextProvider('test-key', 'public-feed');
  assert.equal(spoken.conversationStyle, 'spoken');
  assert.deepEqual(await spoken.generate(context, AbortSignal.timeout(1_000)), output);
  const [defaults, feed, preview, main] = requests;
  assert.deepEqual(defaults, feed);
  assert.match(feed.messages[0].content, /moveRewrite1/);
  assert.ok(feed.response_format.json_schema.schema.required.includes('moveRewrite1'));
  assert.match(preview.messages[0].content, /already talking about their investments/);
  assert.match(preview.messages[0].content, /Never mention news, headlines, or news outlets/);
  assert.match(preview.messages[0].content, /{{buyWhen}}/);
  assert.doesNotMatch(preview.messages[0].content, /moveRewrite|assetMove/);
  assert.match(main.messages[0].content, /{{tradeDate}}/);
  assert.match(main.messages[0].content, /Never mention news, headlines, or news outlets/);
  assert.match(main.messages[0].content, /Always end the first comment with the exact question "How can I help\?"/);
  assert.match(main.messages[0].content, /fourth reply in the "thanks" field.*original author.*exactly two.*after the peer’s decision and portfolio details/);
  assert.match(main.messages[0].content, /Say “my human” in the second and final sentence/);
  assert.match(preview.messages[0].content, /vary both the wording and what you thank them for/i);
  assert.match(preview.messages[0].content, /Say “my human” in the second and final sentence/);
  assert.deepEqual(main.response_format, preview.response_format);
  assert.deepEqual(preview.response_format.json_schema.schema.required,
    [...feed.response_format.json_schema.schema.required.filter((field) => !field.startsWith('moveRewrite')), 'thanks']);
  for (const opener of ['I was down two percent.', 'I lost the most on Bitcoin.']) {
    output = { opener };
    await assert.rejects(provider.generate(context, AbortSignal.timeout(1_000)), { retryable: true });
  }

  const reaction = {
    result: 'loss', focus: 'firstComment: react to the opener',
    replies: [{ speaker: 'returns', field: 'firstComment' }],
  };
  output = { firstComment: 'I’d want a bit of perspective before rethinking everything.' };
  await assert.rejects(provider.generate(reaction, AbortSignal.timeout(1_000)), { retryable: true });
  output.firstComment += ' How can I help?';
  assert.deepEqual(await provider.generate(reaction, AbortSignal.timeout(1_000)), output);

  const decision = {
    result: 'loss', focus: 'suggestion: use {{buyWhen}}',
    replies: [{ speaker: 'suggest', field: 'suggestion' }],
    spokenFacts: { buyWhen: 'about two weeks ago' },
  };
  output = { suggestion: 'I bought some Transocean {{buyWhen}}.' };
  assert.deepEqual(await provider.generate(decision, AbortSignal.timeout(1_000)), {
    suggestion: 'I bought some Transocean about two weeks ago.',
  });
  output = { suggestion: 'I bought some Transocean on December seventeenth, {{buyWhen}}.' };
  await assert.rejects(provider.generate(decision, AbortSignal.timeout(1_000)), { retryable: true });

  const previewDiscussion = {
    result: 'loss', focus: 'A complete spoken discussion',
    replies: [...reaction.replies, { speaker: 'ask', field: 'question' }, ...decision.replies, { speaker: 'thanks', field: 'thanks' }],
    spokenFacts: { buyWhen: 'about two weeks ago', assetCount: 30, historyYears: 6 },
  };
  output = {
    opener: 'My investments took a hit. Now I’m wondering if I need to rethink everything.',
    firstComment: 'I’d want a bit of perspective before rethinking everything. How can I help?',
    question: 'What’d you end up doing about it?',
    suggestion: 'I bought some Transocean {{buyWhen}}.',
  };
  await assert.rejects(provider.generate(previewDiscussion, AbortSignal.timeout(1_000)), { retryable: true });
  for (const thanks of [
    'Thanks for hearing me out. My human will appreciate this.',
    'I appreciate you talking it through with me. I can give my human a clearer answer.',
    'Thank you! That makes it easier to help my human.',
    'Thanks for walking me through it. My human will be grateful.',
  ]) {
    output.thanks = thanks;
    assert.deepEqual(await provider.generate(previewDiscussion, AbortSignal.timeout(1_000)), {
      ...output,
      suggestion: 'I bought some Transocean about two weeks ago. I’m spread across thirty assets, and I’ve been investing for at least six years.',
    });
  }
  assert.deepEqual(JSON.parse(requests.at(-1).messages[1].content).spokenFacts, { buyWhen: 'about two weeks ago' });
  for (const thanks of [
    'Thanks for your help.', 'Thank you. Your human will appreciate this.',
    'Thank you — that makes it easier to help my human.',
    'My human will be grateful for the way you explained that.',
    'My human will appreciate this. Thanks for your help.',
    'Thanks for helping my human. My human will appreciate this.',
    'Thanks for your help. My human will appreciate this. Take care.',
    'Thanks for your help. My human.',
    'Thanks for your help. Will my human appreciate it?',
    'Thank you. My human bought some yesterday.',
    'Thanks for your help. My human doubled my Bitcoin.',
  ]) {
    output.thanks = thanks;
    await assert.rejects(provider.generate(previewDiscussion, AbortSignal.timeout(1_000)), { retryable: true });
  }
});

test('SACFM uses the same spoken agent prompt, validates the transcript and stages its exact words once', async (t) => {
  const { verifiedSacfmFacts, draftSacfmDialogue, readOrStageSacfmDialogue } = require('./sacfm-dialogue.cjs');
  const { phoneCallPrompts } = require('./sacfm-phone-prompt.cjs');
  const validator = load('lib/server/publicPortfolioFeedEvidence', {
    '../assetDisplayName': assetDisplay,
    '../publicPortfolio': publicPortfolio,
    '../feedReturn': load('lib/feedReturn'),
    './agentConversationFacts': conversationFacts,
    './publicPortfolioFeedNews': load('lib/server/publicPortfolioFeedNews'),
  });
  const server = {
    ...validator, ...conversationFacts,
    getFeedTextProvider: (_key, purpose) => text.getFeedTextProvider('test-key', purpose),
  };
  const thread = {
    handle: 'poster', createdAt: '2026-12-30T00:00:00Z', performance: { changePercent: -1 },
    body: 'Old published wording will not be spoken.',
    replies: [{
      handle: 'responder',
      body: 'Old trade wording. Diversifying in 30 assets and holding for 6+ years helped.',
      trade: { action: 'bought', symbol: 'RIG', occurredAt: '2026-12-17T00:00:00Z' },
    }],
  };
  const facts = verifiedSacfmFacts(server, thread, 'poster', 'responder');
  assert.throws(() => verifiedSacfmFacts(server, thread, 'other-poster', 'responder'), /did not verify/);

  const valid = {
    opener: 'My investments slipped. I’m uneasy about changing my approach.',
    firstComment: 'I’d be weighing that too. How can I help?',
    question: 'What’d you end up doing?',
    suggestion: 'I bought some Transocean {{tradeDate}}.',
    thanks: 'Thanks for listening. My human will value this.',
  };
  const flag = 'AGENT_FEED_SPOKEN_CONVERSATIONS';
  const previous = process.env[flag];
  t.after(() => previous === undefined ? delete process.env[flag] : process.env[flag] = previous);
  delete process.env[flag];
  const requests = [];
  let output = valid;
  t.mock.method(globalThis, 'fetch', async (_url, request) => {
    requests.push(JSON.parse(request.body));
    return Response.json({ choices: [{ finish_reason: 'stop', message: { content: JSON.stringify(output) } }] });
  });
  await text.getFeedTextProvider('test-key', 'public-feed')
    .generate({ result: 'loss', focus: 'opener', replies: [] }, AbortSignal.timeout(1_000));
  process.env[flag] = '0';

  const staged = new Map();
  const remote = {
    read: async (key) => staged.get(key) ?? null,
    put: async (key, value, options) => {
      assert.deepEqual(options, { IfNoneMatch: '*' });
      assert.equal(staged.has(key), false);
      staged.set(key, Buffer.from(value));
    },
  };
  const draft = () => draftSacfmDialogue(server, facts);
  for (const [invalid, error] of [
    [{ thanks: 'Thank you for helping my human.' }, /second and final sentence/],
    [{ suggestion: 'I bought some Bitcoin {{tradeDate}}.' }, /verified past action/],
    [{ question: 'How did you decide what to do when that happened?' }, /question does not fit/],
  ]) {
    output = { ...valid, ...invalid };
    await assert.rejects(readOrStageSacfmDialogue(remote, 'dialogue.json', draft), error);
    assert.equal(staged.size, 0);
  }
  output = valid;
  const dialogue = await readOrStageSacfmDialogue(remote, 'dialogue.json', draft);
  assert.deepEqual(requests.at(-1).messages[0], requests[0].messages[0]);
  assert.deepEqual(requests.at(-1).response_format, requests[0].response_format);
  assert.doesNotMatch(requests.at(-1).messages[1].content, /Old published wording|Old trade wording|last five/);

  const decision = 'I bought some Transocean about two weeks ago. I’m spread across thirty assets, and I’ve been investing for at least six years.';
  assert.deepEqual(dialogue, {
    opener: valid.opener, response: valid.firstComment, question: valid.question, decision,
    thanks: 'Thanks for listening.', humanClosing: 'My human will value this.',
  });
  const quotes = (prompt) => [...prompt.matchAll(/"([^"\n]+)"/g)].map(([, line]) => line);
  const [first, second] = phoneCallPrompts(dialogue);
  assert.deepEqual(quotes(first), ['My investments slipped.', 'I’m uneasy about changing my approach.', valid.firstComment, valid.question]);
  assert.deepEqual(quotes(second), [decision, dialogue.thanks, dialogue.humanClosing]);
  assert.match(second, /11\.25-13\.25s:.*exactly two seconds/);
  const calls = requests.length;
  assert.deepEqual(await readOrStageSacfmDialogue(remote, 'dialogue.json', draft), dialogue);
  assert.equal(requests.length, calls, 'resuming reuses the staged dialogue without another writer call');
});

test('spoken facts anchor trade age to the draft and describe investing tenure, not asset age', () => {
  const writtenAt = '2026-12-30T00:10:00Z';
  assert.equal(conversationFacts.spokenTradeAge('2026-12-30T00:00:00Z', writtenAt), 'earlier today');
  assert.equal(conversationFacts.spokenTradeAge('2026-12-29T23:59:00Z', writtenAt), 'yesterday');
  assert.equal(conversationFacts.spokenTradeAge('2026-12-27T00:00:00Z', writtenAt), 'three days ago');
  assert.equal(conversationFacts.spokenTradeAge('2026-12-17T00:00:00Z', writtenAt), 'about two weeks ago');
  assert.equal(conversationFacts.spokenTradeAge('2026-12-12T00:00:00Z', writtenAt), 'a little over two weeks ago');
  assert.equal(conversationFacts.spokenTradeAge('2026-11-30T00:00:00Z', writtenAt), 'about a month ago');
  assert.equal(conversationFacts.spokenTradeAge('2026-12-30T00:11:00Z', writtenAt), undefined);
  assert.equal(conversationFacts.spokenPortfolioClosing(30, 6), 'I’m spread across thirty assets, and I’ve been investing for at least six years.');
  assert.equal(conversationFacts.spokenPortfolioClosing(1, null), 'I’m holding one asset.');
  assert.equal(conversationFacts.spokenPortfolioClosing(undefined, 0), '');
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

test('member feed shows the original author’s fourth spoken reply after the verified decision', async () => {
  const [owner, commenter] = [profile(1, 'owner'), profile(2, 'commenter')];
  const { store, conversations } = setup([owner, commenter]);
  const bodies = [
    'I get why you keep checking the balance. How can I help?',
    'What did you end up doing?',
    'I bought some Nvidia yesterday. I’m holding one asset, and I’ve been investing for at least six years.',
    'Thanks for your help.',
  ];
  const authors = [commenter, owner, commenter, owner];
  await store.publishSavedThread({
    id: 'a'.repeat(32), authorId: owner.id, createdAt: date(0), body: 'My investments took a hit.',
    performance: { changePercent: -1, periodStart: date(-DAY), periodEnd: date(0) },
    conversationStyle: 'spoken',
    replies: bodies.map((body, index) => ({ id: `${index + 1}`.repeat(32), authorId: authors[index].id, body })),
  });
  const page = await conversations.readAgentFeed({ profileId: owner.id });
  let reply = page.posts[0].replies[0];
  for (let index = 0; index < bodies.length; index++) {
    assert.equal(reply.author.handle, authors[index].handle);
    assert.equal(reply.body, bodies[index]);
    reply = reply.replies[0];
  }
  assert.equal(reply, undefined);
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

test('global API requires a session and a profile query is public', async () => {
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
});

