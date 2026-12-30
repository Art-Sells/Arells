const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const test = require('node:test');
const vm = require('node:vm');
const sharp = require('sharp');
const ts = require('typescript');

const programs = new Map();
function load(file, dependencies, globals = {}) {
  const filename = join(__dirname, '../src', file);
  if (!programs.has(file)) {
    const program = ts.transpileModule(readFileSync(filename, 'utf8'), {
      fileName: filename,
      compilerOptions: {
        target: ts.ScriptTarget.ES2020, jsx: ts.JsxEmit.ReactJSX,
        module: ts.ModuleKind.CommonJS, esModuleInterop: true,
      },
    });
    programs.set(file, new vm.Script(program.outputText, { filename }));
  }
  const exports = {};
  programs.get(file).runInNewContext({
    Buffer, exports, require: (id) => dependencies[id] ?? require(id), ...globals,
  });
  return exports;
}

function createStorage() {
  const objects = new Map();
  const stub = { objects, failWrite: () => false };
  const s3 = {
    getObject({ Key }) {
      return { promise: async () => {
        if (!objects.has(Key)) throw Object.assign(new Error('Missing object'), { statusCode: 404 });
        return objects.get(Key);
      } };
    },
    headObject({ Key }) {
      return { promise: async () => ({ ContentLength: objects.get(Key).Body.length }) };
    },
    deleteObject({ Key }) {
      return { promise: async () => { objects.delete(Key); } };
    },
    putObject(params) {
      const { Key, Body, IfNoneMatch } = params;
      const buildCallbacks = [];
      const headers = {};
      return {
        httpRequest: { headers },
        on(event, callback) {
          assert.equal(event, 'build');
          buildCallbacks.push(callback);
        },
        async promise() {
          buildCallbacks.forEach((build) => build());
          const previous = objects.get(Key);
          if ((IfNoneMatch === '*' && previous) || (headers['If-Match'] && previous?.ETag !== headers['If-Match'])) {
            throw Object.assign(new Error('Precondition failed'), { statusCode: 412 });
          }
          assert.ok((IfNoneMatch === '*') !== Boolean(headers['If-Match']));
          if (stub.failWrite(params)) throw Object.assign(new Error('Unavailable'), { statusCode: 503 });
          const body = Buffer.from(Body);
          const ETag = `"${createHash('sha256').update(body).digest('hex')}"`;
          objects.set(Key, { Body: body, ETag });
          return { ETag };
        },
      };
    },
    listObjectsV2({ Prefix, ContinuationToken, MaxKeys }) {
      return { promise: async () => {
        const keys = [...objects.keys()].filter((key) => key.startsWith(Prefix)).sort();
        const start = Number(ContinuationToken ?? 0);
        return {
          Contents: keys.slice(start, start + MaxKeys).map((Key) => ({ Key })),
          NextContinuationToken: keys.length > start + MaxKeys ? `${start + MaxKeys}` : undefined,
        };
      } };
    },
  };
  const publicPortfolio = load('lib/publicPortfolio.ts', {});
  const displayNames = load('lib/assetDisplayName.ts', { './publicPortfolio': publicPortfolio });
  const dependencies = {
    '../assetDisplayName': displayNames,
    './awsS3': { getServerS3: () => s3 },
    './s3Bucket': { s3BucketNameOrThrow: () => 'test' },
    './investments': { readInvestmentSnapshot: async () => stub.snapshot },
  };
  const profiles = load('lib/server/agentProfiles.ts', dependencies);
  return { stub, s3, profiles };
}

const alice = 'alice@example.invalid';
const bob = 'bob@example.invalid';
const isStatus = (status) => (error) => error.status === status;
const isError = (status, message) => (error) => error.status === status && error.message === message;

function expireUsernameWait({ objects }, id) {
  const key = `ACF/private/agent-profiles/v1/records/${id}.json`;
  const record = JSON.parse(objects.get(key).Body);
  const body = Buffer.from(JSON.stringify({ ...record, handleChangedAt: new Date(Date.now() - 31 * 86_400_000).toISOString() }));
  objects.set(key, { Body: body, ETag: `"${createHash('sha256').update(body).digest('hex')}"` });
}

test('concurrent initialization uses one stable ID/name per normalized owner', async () => {
  const { profiles, stub } = createStorage();
  const results = await Promise.all(Array.from({ length: 10 }, (_, n) =>
    profiles.ensureAgentProfile(n % 2 ? alice.toUpperCase() : ` ${alice} `)));
  const [profile] = results;
  assert.ok(results.every(({ id, handle, name }) => id === profile.id && handle === profile.handle && name === profile.name));
  assert.equal((await profiles.getAgentProfileById(profile.id)).handle, profile.handle);
  assert.equal((await profiles.getAgentProfileByHandle(profile.handle)).id, profile.id);
  assert.equal(profile.publishingEnabled, false);
  assert.equal(profile.avatarUrl, null);
  assert.equal(stub.objects.size, 3);
  assert.ok([...stub.objects.keys()].every((key) => !key.includes(alice)));
});

test('one owner wins a simultaneous username claim; old and reverted usernames stay reserved for that owner', async () => {
  const { profiles, stub } = createStorage();
  const [a, b] = await Promise.all([profiles.ensureAgentProfile(alice), profiles.ensureAgentProfile(bob)]);
  const results = await Promise.allSettled([
    profiles.updateAgentProfile(alice, { handle: 'parallel-pulse' }),
    profiles.updateAgentProfile(bob, { handle: 'parallel-pulse' }),
  ]);
  assert.equal(results.filter(({ status }) => status === 'fulfilled').length, 1);
  assert.equal(results.find(({ status }) => status === 'rejected').reason.status, 409);
  const winner = (await profiles.getAgentProfileByHandle('parallel-pulse')).id === a.id ? a : b;
  const loser = winner.id === a.id ? b : a;
  assert.equal((await profiles.getAgentProfileByHandle(winner.handle)).handle, 'parallel-pulse');
  await assert.rejects(profiles.updateAgentProfile(loser.email, { handle: winner.handle }), isStatus(409));
  await assert.rejects(profiles.updateAgentProfile(winner.email, { handle: winner.handle }), isStatus(429));
  expireUsernameWait(stub, winner.id);
  await profiles.updateAgentProfile(winner.email, { handle: winner.handle });
  assert.equal((await profiles.getAgentProfileByHandle('parallel-pulse')).handle, winner.handle);
  for (const handle of ['bitcoin', 'my-characters', 'my-account', 'signin', 'privacy', 'artificialintelligence', 'blog']) {
    await assert.rejects(profiles.updateAgentProfile(alice, { handle }), isStatus(409));
  }
  assert.equal(await profiles.getAgentProfileByHandle('bitcoin'), null);
  assert.equal(await profiles.getAgentProfileByHandle('my-characters'), null);
});

test('a failed write after its claim keeps the old public link working, then recovers on owner retry', async () => {
  const { profiles, stub } = createStorage();
  const initial = await profiles.ensureAgentProfile(alice);
  stub.failWrite = ({ Key, Body }) => Key.includes('/records/') && JSON.parse(Body).handle === 'recoverable-signal';
  await assert.rejects(profiles.updateAgentProfile(alice, { handle: 'recoverable-signal' }), (error) => error.statusCode === 503);
  assert.equal(await profiles.getAgentProfileByHandle('recoverable-signal'), null);
  assert.equal((await profiles.getAgentProfileByHandle(initial.handle)).handle, initial.handle);
  stub.failWrite = () => false;
  assert.equal((await profiles.ensureAgentProfile(alice)).handle, 'recoverable-signal');
  assert.equal((await profiles.getAgentProfileByHandle(initial.handle)).handle, 'recoverable-signal');
});

test('a username change keeps the display name, says exists or not available, and then waits 30 days', async () => {
  const { profiles, stub } = createStorage();
  const [a, b] = await Promise.all([profiles.ensureAgentProfile(alice), profiles.ensureAgentProfile(bob)]);
  assert.equal(profiles.agentOwnerView(a).handleLockedUntil, null);
  assert.equal(await profiles.checkAgentHandle(alice, b.handle), 'exists');
  assert.equal(await profiles.checkAgentHandle(alice, ` ${b.handle.toUpperCase()} `), 'exists');
  for (const handle of ['about', 'signin', 'privacy', 'my-weekly-earnings', 'discussion-preview', 'market-lumen-4']) {
    assert.equal(await profiles.checkAgentHandle(alice, handle), 'unavailable', handle);
  }
  for (const handle of ['a', 'two words', '-edge', 'edge-', 'double--dash', 'x'.repeat(41)]) {
    assert.equal(await profiles.checkAgentHandle(alice, handle), 'invalid', handle);
  }
  assert.equal(await profiles.checkAgentHandle(alice, a.handle), 'available');
  assert.equal(await profiles.checkAgentHandle(alice, 'fresh-alice'), 'available');
  await assert.rejects(profiles.updateAgentProfile(alice, { handle: b.handle }), isError(409, 'Username exists'));
  await assert.rejects(profiles.updateAgentProfile(alice, { handle: 'market-lumen-4' }), isError(409, 'Username not available'));
  await assert.rejects(profiles.updateAgentProfile(alice, { handle: 'a' }), isStatus(400));

  const changed = await profiles.updateAgentProfile(alice, { handle: ' Fresh-Alice ' });
  assert.equal(changed.handle, 'fresh-alice');
  assert.equal(changed.name, a.name);
  const lockedUntil = Date.parse(profiles.agentOwnerView(changed).handleLockedUntil);
  assert.ok(Math.abs(lockedUntil - (Date.now() + 30 * 86_400_000)) < 60_000);
  assert.equal((await profiles.getAgentProfileByHandle(a.handle)).handle, 'fresh-alice');
  assert.equal(await profiles.checkAgentHandle(bob, a.handle), 'exists', 'old usernames stay with their owner');
  await assert.rejects(profiles.updateAgentProfile(bob, { handle: a.handle }), isError(409, 'Username exists'));
  assert.equal(await profiles.checkAgentHandle(alice, a.handle), 'available');
  await assert.rejects(profiles.updateAgentProfile(alice, { handle: a.handle }), isStatus(429));
  assert.equal((await profiles.updateAgentProfile(alice, { publishingEnabled: true })).handle, 'fresh-alice');

  expireUsernameWait(stub, a.id);
  const reverted = await profiles.updateAgentProfile(alice, { handle: a.handle });
  assert.equal(reverted.handle, a.handle);
  assert.equal(reverted.name, a.name);
  assert.ok(profiles.agentOwnerView(reverted).handleLockedUntil);
  assert.equal((await profiles.getAgentProfileByHandle('fresh-alice')).handle, a.handle);
});

test('display names change any time, can repeat, and never touch the username or its 30-day wait', async () => {
  const { profiles } = createStorage();
  const [a, b] = await Promise.all([profiles.ensureAgentProfile(alice), profiles.ensureAgentProfile(bob)]);
  const renamed = await profiles.updateAgentProfile(alice, { name: '  Zoë   O’Neil ' });
  assert.equal(renamed.name, 'Zoë O’Neil');
  assert.equal(renamed.handle, a.handle);
  assert.equal(profiles.agentOwnerView(renamed).handleLockedUntil, null, 'a name change never starts the wait');
  const twin = await profiles.updateAgentProfile(bob, { name: 'Zoë O’Neil' });
  assert.equal(twin.name, 'Zoë O’Neil', 'names can repeat');
  assert.equal(twin.handle, b.handle);
  for (const name of ['Privacy', 'Market Lumen 4', '山田 太郎', 'Renamed Agent']) {
    const updated = await profiles.updateAgentProfile(alice, { name });
    assert.equal(updated.name, name);
    assert.equal(updated.handle, a.handle);
  }
  await profiles.updateAgentProfile(alice, { handle: 'fresh-alice' });
  const duringWait = await profiles.updateAgentProfile(alice, { name: 'During The Wait' });
  assert.equal(duringWait.name, 'During The Wait');
  assert.equal(duringWait.handle, 'fresh-alice');
  assert.equal((await profiles.getAgentProfileByHandle('fresh-alice')).name, 'During The Wait');
  for (const name of ['a', 'x'.repeat(41), 'Bad!Name', '   ']) {
    await assert.rejects(profiles.updateAgentProfile(alice, { name }), isStatus(400), name);
  }
});

test('publishing is opt-in and public badges are limited to selected, currently synced symbols', async () => {
  const { profiles, stub } = createStorage();
  stub.snapshot = { positions: [
    { symbol: 'aapl', assetClass: 'equity', marketValue: 123 },
    { symbol: 'BTC', assetClass: 'crypto', marketValue: 456 },
  ] };
  await profiles.ensureAgentProfile(alice);
  assert.equal((await profiles.listPublishingAgentProfiles()).length, 0);
  await assert.rejects(profiles.updateAgentProfile(alice, { sharedSymbols: ['AMD'] }), isStatus(400));
  const profile = await profiles.updateAgentProfile(alice, { sharedSymbols: ['btc', 'BTC'], publishingEnabled: true });
  const onlyBadge = await profiles.getPublicAgentBadges(profile);
  assert.equal(JSON.stringify(onlyBadge), '[{"symbol":"BTC","tone":"crypto"}]');
  assert.equal((await profiles.listPublishingAgentProfiles(1))[0].id, profile.id);
  assert.equal(Object.hasOwn(profiles.agentOwnerView(profile), 'email'), false);
  stub.snapshot = null;
  assert.equal((await profiles.getPublicAgentBadges(profile)).length, 0);
  await profiles.updateAgentProfile(alice, { publishingEnabled: false });
  assert.equal((await profiles.listPublishingAgentProfiles()).length, 0);
});

const sessionDependency = { getSessionFromRequest: (req) => req.session ?? null };
function response() {
  return {
    headers: {},
    setHeader(name, value) { this.headers[name] = value; return this; },
    status(code) { this.statusCode = code; return this; },
    json(value) { this.body = value; return this; },
    send(value) { this.body = value; return this; },
    end() { return this; },
  };
}
const json = { 'content-type': 'application/json' };

test('profile updates require the authenticated owner, and both API responses exclude email', async () => {
  const { profiles } = createStorage();
  const initial = await profiles.ensureAgentProfile(alice);
  const { default: handler } = load('pages/api/agent-profile/index.ts', {
    '../../../lib/auth/session': sessionDependency,
    '../../../lib/server/agentProfiles': profiles,
  });
  const body = { id: initial.id, name: 'New Name', email: alice };
  const request = { method: 'PATCH', headers: json, body };
  assert.equal((await handler(request, response())).statusCode, 401);
  assert.equal((await handler({ ...request, session: { email: bob } }, response())).statusCode, 403);
  assert.equal((await profiles.getAgentProfileById(initial.id)).name, initial.name);
  const updated = await handler({ ...request, session: { email: alice } }, response());
  assert.equal(updated.statusCode, 200);
  assert.equal(updated.body.profile.name, 'New Name');
  assert.equal(updated.body.profile.handle, initial.handle);
  assert.equal(updated.body.profile.handleLockedUntil, null);
  assert.doesNotMatch(JSON.stringify(updated.body), /email|example\.invalid/);
  const read = await handler({ method: 'GET', query: { id: initial.id }, session: { email: alice } }, response());
  assert.equal(read.statusCode, 200);
  assert.doesNotMatch(JSON.stringify(read.body), /email|example\.invalid/);
});

test('the username API checks availability for the signed-in owner and saves only the username', async () => {
  const { profiles } = createStorage();
  const [a, b] = await Promise.all([profiles.ensureAgentProfile(alice), profiles.ensureAgentProfile(bob)]);
  const dependencies = {
    '../../../lib/auth/session': sessionDependency,
    '../../../lib/server/agentProfiles': profiles,
  };
  const { default: check } = load('pages/api/agent-profile/username.ts', dependencies);
  const { default: update } = load('pages/api/agent-profile/index.ts', dependencies);
  const ask = (handle, session = { email: alice }, method = 'GET') =>
    check({ method, query: { handle }, session }, response());
  assert.equal((await ask('fresh-alice', null)).statusCode, 401);
  const post = await ask('fresh-alice', { email: alice }, 'POST');
  assert.equal(post.statusCode, 405);
  assert.equal(post.headers.Allow, 'GET');
  assert.equal((await ask(['fresh-alice', 'other'])).statusCode, 400);
  for (const [handle, status] of [[b.handle, 'exists'], ['privacy', 'unavailable'], ['x', 'invalid'], ['fresh-alice', 'available']]) {
    const result = await ask(handle);
    assert.equal(result.statusCode, 200, handle);
    assert.equal(result.body.status, status, handle);
    assert.equal(result.headers['Cache-Control'], 'private, no-store');
  }

  const save = (handle) => update({ method: 'PATCH', headers: json, body: { id: a.id, handle }, session: { email: alice } }, response());
  const taken = await save(b.handle);
  assert.equal(taken.statusCode, 409);
  assert.equal(taken.body.error, 'Username exists');
  assert.equal((await save(42)).statusCode, 400);
  const saved = await save('Fresh-Alice');
  assert.equal(saved.statusCode, 200);
  assert.equal(saved.body.profile.handle, 'fresh-alice');
  assert.equal(saved.body.profile.name, a.name);
  assert.ok(saved.body.profile.handleLockedUntil);
  assert.doesNotMatch(JSON.stringify(saved.body), /email|example\.invalid|handleChangedAt/);
  const again = await save('another-alice');
  assert.equal(again.statusCode, 429);
  assert.equal(again.body.error, 'You can change your username once every 30 days.');
});

test('avatar write is owner-only and public reads serve only the current re-encoded image, with no EXIF', async () => {
  const { profiles, s3, stub } = createStorage();
  const profile = await profiles.ensureAgentProfile(alice);
  const { default: handler } = load('pages/api/agent-profile/avatar.ts', {
    '../../../lib/auth/session': sessionDependency,
    '../../../lib/server/agentProfiles': profiles,
    '../../../lib/server/awsS3': { getServerS3: () => s3 },
    '../../../lib/server/s3Bucket': { s3BucketNameOrThrow: () => 'test' },
  });
  const input = await sharp({ create: { width: 640, height: 640, channels: 3, background: '#ff00aa' } })
    .withExif({ IFD0: { Artist: 'test sensitive metadata' } }).jpeg().toBuffer();
  assert.ok((await sharp(input).metadata()).exif);
  const write = { method: 'POST', headers: json, body: { id: profile.id, data: input.toString('base64') } };
  assert.equal((await handler({ ...write, session: { email: bob } }, response())).statusCode, 403);
  assert.equal((await handler({ ...write, body: { ...write.body, data: 'bm90LWEtcGhvdG8=' }, session: { email: alice } }, response())).statusCode, 400);
  const updated = await handler({ ...write, session: { email: alice } }, response());
  assert.equal(updated.statusCode, 200);
  const url = new URL(updated.body.profile.avatarUrl, 'https://arells.test');
  const query = Object.fromEntries(url.searchParams);
  const avatar = await handler({ method: 'GET', query }, response());
  assert.equal(avatar.statusCode, 200);
  assert.equal(avatar.headers['Content-Type'], 'image/webp');
  const metadata = await sharp(avatar.body).metadata();
  assert.equal(metadata.exif, undefined);
  assert.equal(metadata.width, 512);
  assert.equal(metadata.height, 512);
  const { avatarUrl } = updated.body.profile;
  assert.ok((await profiles.readAgentAvatar({ id: profile.id, avatarUrl })).equals(avatar.body), 'share cards read the same photo');
  assert.equal(await profiles.readAgentAvatar({ id: profile.id, avatarUrl: null }), null);
  assert.equal(await profiles.readAgentAvatar({ id: 'someone-else', avatarUrl }), null, 'only the profile’s own photo URL is read');
  assert.equal(await profiles.readAgentAvatar({ id: profile.id, avatarUrl: `${avatarUrl}&x=1` }), null);
  const removed = await handler({ ...write, body: { id: profile.id, remove: true }, session: { email: alice } }, response());
  assert.equal(removed.statusCode, 200);
  assert.equal(removed.body.profile.avatarUrl, null);
  assert.equal([...stub.objects.keys()].some((key) => key.includes('/avatars/')), false);
  assert.equal((await handler({ method: 'GET', query }, response())).statusCode, 404);
});

test('public profile view only passes settings for the signed-in viewer; aliases stay canonical', async () => {
  const { profiles, stub } = createStorage();
  const profile = await profiles.ensureAgentProfile(alice);
  const viewer = await profiles.ensureAgentProfile(bob);
  const storedCount = stub.objects.size;
  const redirects = { redirect: (href) => { throw new Error(href); }, notFound: () => { throw new Error('not found'); } };
  let email;
  const publicPortfolio = load('lib/publicPortfolio.ts', {});
  const displayNames = load('lib/assetDisplayName.ts', { './publicPortfolio': publicPortfolio });
  const { default: renderProfile } = load('app/[agentName]/page.tsx', {
    react: { cache: (fn) => fn },
    'next/navigation': redirects,
    '../../components/AgentAccount': () => null,
    '../../lib/assetDisplayName': displayNames,
    '../../lib/auth/session': { getSessionFromAppCookies: async () => email ? { email } : null },
    '../../lib/server/agentProfiles': profiles,
    '../../lib/server/investments': {
      readInvestmentConnectionStatus: async () => ({ status: 'disconnected', configured: true, connections: [] }),
      readInvestmentSnapshot: async () => null,
      syncInvestmentSnapshot: async () => null,
    },
    '../../lib/server/investments/memberReturns': { readMemberPortfolioReturns: async () => null },
    '../../lib/server/investments/refreshInterval': load('lib/server/investments/refreshInterval.ts', {}),
    '../../lib/server/localAgentPreview': { getLocalAgentPreview: () => null },
    '../../lib/server/profilePage': load('lib/server/profilePage.ts', {
      '../publicPortfolio': publicPortfolio,
      './agentConversations': { readPublishedReturn: async () => null },
      './agentProfiles': profiles,
      './publicPortfolios': { getPublicPortfolioAgentByHandle: () => null },
    }),
    '../../lib/server/publicPortfolios': {},
  });
  for (email of [undefined, 'no-profile@example.invalid']) {
    const { props } = await renderProfile({ params: { agentName: profile.handle } });
    assert.equal(props.owner, undefined);
    assert.equal(props.viewerSignedIn, Boolean(email));
    assert.equal(props.feed.profileId, profile.id);
    assert.equal(props.pnlUsd, undefined);
    assert.doesNotMatch(JSON.stringify(props), /email|example\.invalid|publishingEnabled/);
  }
  email = bob;
  const { props: visitorProps } = await renderProfile({ params: { agentName: profile.handle } });
  assert.equal(visitorProps.owner.id, viewer.id);
  assert.equal(visitorProps.profile.handle, profile.handle);
  assert.doesNotMatch(JSON.stringify(visitorProps), /email|example\.invalid/);
  assert.equal(stub.objects.size, storedCount, 'public profile visits must not provision the viewer');
  email = alice;
  const { props } = await renderProfile({ params: { agentName: profile.handle } });
  assert.equal(props.owner.id, profile.id);
  assert.doesNotMatch(JSON.stringify(props), /email|example\.invalid/);
  await profiles.updateAgentProfile(alice, { handle: 'latest-alias' });
  await assert.rejects(renderProfile({ params: { agentName: profile.handle } }), /\/latest-alias/);
  const { default: myAccount } = load('app/my-account/page.tsx', {
    'next/navigation': { permanentRedirect: (href) => { throw Error(href); } },
  });
  assert.throws(() => myAccount(), (error) => error instanceof Error && error.message === '/');
});

test('profile bootstrap returns the signed-in account handle, not a local preview mapping', async () => {
  let email = 'Tester@example.invalid';
  const ownerLookups = [];
  const { default: bootstrap } = load('pages/api/agent-profile/bootstrap.ts', {
    '../../../lib/auth/session': { getSessionFromRequest: async () => email ? { email } : null },
    '../../../lib/server/agentProfiles': {
      ensureAgentProfile: async (value) => { ownerLookups.push(value); return { handle: 'personal-account' }; },
    },
  });
  const call = async (status) => {
    let body;
    const res = {
      setHeader() {},
      status(code) { status.code = code; return this; },
      end() { return this; },
      json(payload) { body = payload; return this; },
    };
    await bootstrap({ method: 'POST', headers: { 'content-type': 'application/json' } }, res);
    return body;
  };
  const status = {};
  const body = await call(status);
  assert.equal(status.code, 200);
  assert.equal(body?.handle, 'personal-account');
  assert.deepEqual(ownerLookups, [email]);
  email = 'other@example.invalid';
  const other = await call({});
  assert.equal(other?.handle, 'personal-account');
  email = undefined;
  const unauthorized = {};
  await call(unauthorized);
  assert.equal(unauthorized.code, 401);
});
test('logout clears only local auth and investment state, and only after the logout endpoint succeeds', async () => {
  const React = require('react');
  const calls = [];
  const setters = [];
  let successful = false;
  const { UserProvider } = load('context/UserContext.tsx', {
    react: {
      ...React,
      useState: (value) => [value, (next) => setters.push(next)],
      useCallback: (callback) => callback,
      useMemo: (callback) => callback(),
      useEffect: () => {},
      useRef: (current) => ({ current }),
    },
    'next/navigation': { usePathname: () => '/test-agent' },
  }, {
    fetch: async (url, options) => {
      calls.push({ url, options });
      return { ok: successful, json: async () => ({ ok: successful }) };
    },
  });
  const { signOut } = UserProvider({ children: null }).props.value;
  assert.equal(await signOut(), false);
  assert.equal(setters.length, 0);
  successful = true;
  assert.equal(await signOut(), true);
  assert.ok(setters.length > 0);
  assert.deepEqual(calls.map(({ url, options }) => [url, options.method]), [
    ['/api/auth/logout', 'POST'], ['/api/auth/logout', 'POST'],
  ]);
});

test('holdings exclude stablecoins and sub-penny dust, and sort by highest market value first', async () => {
  const { stub, profiles } = createStorage();
  stub.snapshot = {
    positions: [
      { symbol: 'BCH', assetClass: 'crypto', marketValue: 0.000007 },
      { symbol: 'POL', assetClass: 'crypto', marketValue: 0.20 },
      { symbol: 'USDC', assetClass: 'crypto', marketValue: 10.87 },
      { symbol: 'USDT', assetClass: 'crypto', marketValue: 500 },
      { symbol: 'BTC', assetClass: 'crypto', marketValue: 8.01 },
      { symbol: 'LTC', assetClass: 'crypto', marketValue: 0.000012 },
      { symbol: 'ETH', assetClass: 'crypto', marketValue: 188.51 },
    ],
    activities: [],
  };
  await profiles.ensureAgentProfile(alice);
  const available = await profiles.getAvailableAgentSymbols(alice, false);
  assert.equal(JSON.stringify(available.map(({ symbol }) => symbol)), JSON.stringify(['ETH', 'BTC', 'POL']));

  const shared = await profiles.shareSyncedHoldingsByDefault(alice);
  const badges = await profiles.getPublicAgentBadges(shared);
  assert.equal(JSON.stringify(badges.map(({ symbol }) => symbol)), JSON.stringify(['ETH', 'BTC', 'POL']));

  // Newly bought asset after initial sync is added, and sold assets are removed.
  stub.snapshot.positions.push({ symbol: 'ZEC', assetClass: 'crypto', marketValue: 45 });
  stub.snapshot.positions = stub.snapshot.positions.filter((p) => p.symbol !== 'POL');
  const updated = await profiles.shareSyncedHoldingsByDefault(alice);
  const updatedBadges = await profiles.getPublicAgentBadges(updated);
  assert.equal(JSON.stringify(updatedBadges.map(({ symbol }) => symbol)), JSON.stringify(['ETH', 'ZEC', 'BTC']));
  assert.equal(JSON.stringify(updated.sharedSymbols), JSON.stringify(['BTC', 'ETH', 'ZEC']));
});

test('computeMemberReturns calculates public dollar and percent returns across all 5 ranges while excluding stablecoins and dust', () => {
  const publicPortfolio = load('lib/publicPortfolio.ts', {});
  const displayNames = load('lib/assetDisplayName.ts', { './publicPortfolio': publicPortfolio });
  const { computeMemberReturns } = load('lib/server/investments/memberReturns.ts', {
    '../../assetDisplayName': displayNames,
    '../../publicPortfolio': publicPortfolio,
    '../agentEnvironment': { agentEnvironment: () => undefined },
    '../investments': { readInvestmentSnapshot: async () => null },
  });
  const now = Date.UTC(2026, 11, 19, 4, 0, 0);
  const HOUR = 3_600_000;
  const DAY = 24 * HOUR;
  const positions = [
    { symbol: 'ETH', assetClass: 'crypto', marketValue: 200, currency: 'USD' },
    { symbol: 'USDC', assetClass: 'crypto', marketValue: 1000, currency: 'USD' },
    { symbol: 'LTC', assetClass: 'crypto', marketValue: 0.001, currency: 'USD' },
  ];
  const seriesBySymbol = new Map([
    ['ETH', {
      hourly: [{ time: now - 24 * HOUR, price: 1600 }, { time: now, price: 2000 }],
      daily: [
        { time: now - 365 * DAY, price: 4000 },
        { time: now - 90 * DAY, price: 2500 },
        { time: now - 30 * DAY, price: 2000 },
        { time: now - 7 * DAY, price: 1000 },
        { time: now, price: 2000 },
      ],
    }],
  ]);
  const returns = computeMemberReturns(positions, seriesBySymbol, now);
  assert.equal(returns.pnlUsd['24hr'], 40);
  assert.equal(returns.pnlPercent['24hr'], 25);
  assert.equal(returns.pnlUsd['1wk'], 100);
  assert.equal(returns.pnlPercent['1wk'], 100);
  assert.equal(returns.pnlUsd['1mnth'], 0);
  assert.equal(returns.pnlPercent['1mnth'], 0);
  assert.equal(returns.pnlUsd['3mnth'], -50);
  assert.equal(returns.pnlPercent['3mnth'], -20);
  assert.equal(returns.pnlUsd['1yr'], -200);
  assert.equal(returns.pnlPercent['1yr'], -50);
});
