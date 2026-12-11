const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const ts = require('typescript');

const PREFIX = 'ACF/public-portfolio-feed/v1/';
const CONTROL = `${PREFIX}control.json`;
const canonicalKey = (id) => `${PREFIX}threads/${id}.json`;
const source = fs.readFileSync(path.join(__dirname, 'publicPortfolioFeedStore.ts'), 'utf8');
const { outputText } = ts.transpileModule(source, {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020, strict: true },
});

function setup() {
  let now = Date.parse('2026-03-16T12:00:00Z');
  const deadline = () => now + 10_000;
  const objects = new Map();
  const hooks = {};
  let version = 0;
  const seed = (key, value) => objects.set(key, { Body: Buffer.from(JSON.stringify(value)), ETag: `"${version++}"` });
  const read = (key) => JSON.parse(objects.get(key).Body.toString());
  const client = {
    getObject: ({ Key }) => ({
      abort() {},
      async promise() {
        if (!objects.has(Key)) throw { statusCode: 404 };
        return objects.get(Key);
      },
    }),
    putObject({ Key, Body, IfNoneMatch }) {
      const request = {
        abort() {},
        httpRequest: { headers: {} },
        on(event, listener) { assert.equal(event, 'build'); listener(); },
        async promise() {
          const value = JSON.parse(Body);
          await hooks.beforePut?.(Key, value);
          const current = objects.get(Key);
          const match = request.httpRequest.headers['If-Match'];
          if (match) assert.equal(IfNoneMatch, undefined);
          else assert.equal(IfNoneMatch, '*');
          if (match ? current?.ETag !== match : current) throw { statusCode: 412 };
          seed(Key, value);
          await hooks.afterPut?.(Key, value);
          return {};
        },
      };
      return request;
    },
  };
  const deps = {
    'node:crypto': { ...crypto, randomInt: (min, max) => max === undefined ? 0 : min },
    './awsS3': { getServerS3: () => client, isMissingS3Object: (error) => error?.statusCode === 404 },
    './publicPortfolioStorage': { publicPortfolioStoragePrefix: () => PREFIX },
    './s3Bucket': { s3BucketNameOrThrow: () => 'mock-only' },
  };
  const store = {};
  class Clock extends Date {
    static now() { return now; }
  }
  new Function('exports', 'require', 'Date', outputText)(store, (id) => {
    assert.ok(Object.hasOwn(deps, id), `Unmocked dependency loaded: ${id}`);
    return deps[id];
  }, Clock);
  const acquire = async () => {
    const claim = await store.acquirePublicFeedLease(5, 40, deadline());
    assert.equal(claim.outcome, 'acquired');
    return claim;
  };
  let sequence = 0;
  const thread = (result) => {
    const id = (++sequence).toString(16).padStart(32, '0');
    const time = new Date(now).toISOString();
    return {
      id, createdAt: time, handle: `owner-${sequence}`, body: 'Verified result', replies: [],
      performance: { changePercent: { loss: -0.001, gain: 0.001, flat: 0 }[result], periodStart: time, periodEnd: time },
    };
  };
  const reserve = (lease, { id, handle }, result) => store.reservePublicFeedPost(lease, id, 100, deadline(), {
    author: handle, commenters: [], maxPerCommenter: 2, spacingMs: 0, result,
  });
  const publish = (post) => store.publishPublicSavedThread(post, deadline());
  const settle = (lease) => store.settlePublicFeedPost(lease, deadline());
  const commit = async (lease, result, post = thread(result)) => {
    assert.equal(await reserve(lease, post, result), true);
    assert.equal(await publish(post), true);
    return settle(lease);
  };
  return {
    store, seed, read, hooks, acquire, reserve, publish, settle, commit, thread, deadline,
    advance: (delta) => { now += delta; },
  };
}

test('mix migrates old control, varies both group sizes, and ignores flats and legacy posts', async () => {
  const s = setup();
  s.seed(CONTROL, { completedThrough: -1, slot: -1, postClaims: [], calls: 0, day: '2026-03-16' });
  const { lease, mix } = await s.acquire();
  assert.equal(mix, 'loss');
  assert.equal(await s.reserve(lease, s.thread('gain'), 'gain'), false);
  assert.equal(await s.commit(lease, undefined, s.thread('gain')), 'loss');
  assert.equal(await s.commit(lease, 'flat'), 'loss');

  let kind = mix;
  const groups = [];
  for (let cycle = 0; cycle < 4; cycle++) {
    const lengths = [];
    for (const [result, min, max] of [['loss', 2, 5], ['gain', 1, 2]]) {
      assert.equal(kind, result);
      assert.equal(await s.commit(lease, 'flat'), result);
      for (let length = 1; length <= max; length++) {
        kind = await s.commit(lease, result);
        if (kind !== result) {
          assert.ok(length >= min);
          lengths.push(length);
          break;
        }
      }
      assert.notEqual(kind, result);
    }
    if (groups.length) {
      assert.notEqual(lengths[0], groups.at(-1)[0]);
      assert.notEqual(lengths[1], groups.at(-1)[1]);
    }
    groups.push(lengths);
  }
});

test('takeover reconciles an unacknowledged canonical write once across UTC rollover', async () => {
  const s = setup();
  s.advance(12 * 60 * 60_000 - 30_000);
  const { lease } = await s.acquire();
  assert.equal(await s.commit(lease, 'loss'), 'loss');
  const post = s.thread('loss');
  assert.equal(await s.reserve(lease, post, 'loss'), true);
  s.hooks.afterPut = (key) => {
    if (key === canonicalKey(post.id)) throw new Error('lost canonical acknowledgement');
  };
  await assert.rejects(s.publish(post), /lost canonical acknowledgement/);
  s.hooks.afterPut = undefined;

  s.advance(65_001);
  const next = await s.acquire();
  assert.equal(next.mix, 'gain');
  assert.equal(await s.settle(lease), 'gain');
  assert.equal(await s.settle(next.lease), 'gain');
  assert.deepEqual(await s.store.readPublicSavedThread(post.id, s.deadline()), post);
  assert.equal(await s.commit(next.lease, 'gain'), 'loss');
  assert.equal(await s.reserve(next.lease, post, 'loss'), false);
});

test('retrying settlement after a lost control acknowledgement does not consume another loss', async () => {
  const s = setup();
  const { lease } = await s.acquire();
  const post = s.thread('loss');
  assert.equal(await s.reserve(lease, post, 'loss'), true);
  assert.equal(await s.publish(post), true);
  s.hooks.afterPut = (key) => {
    if (key === CONTROL) throw new Error('lost control acknowledgement');
  };
  await assert.rejects(s.settle(lease), /lost control acknowledgement/);
  s.hooks.afterPut = undefined;

  assert.equal(await s.settle(lease), 'loss');
  assert.equal(await s.reserve(lease, post, 'loss'), false);
  assert.equal(await s.commit(lease, 'loss'), 'gain');
});

test('takeover fences a delayed canonical write and lets the same ID retry without counting twice', async () => {
  const s = setup();
  const { lease } = await s.acquire();
  assert.equal(await s.commit(lease, 'loss'), 'loss');
  const post = s.thread('loss');
  assert.equal(await s.reserve(lease, post, 'loss'), true);
  let started;
  const entered = new Promise((resolve) => { started = resolve; });
  let release;
  const pause = new Promise((resolve) => { release = resolve; });
  s.hooks.beforePut = (key, value) => {
    if (key === canonicalKey(post.id) && value.id) {
      started();
      return pause;
    }
  };
  const stale = assert.rejects(s.publish(post), s.store.PublicFeedTimeout);
  await entered;
  try {
    s.advance(65_001);
    const next = await s.acquire();
    assert.equal(next.mix, 'loss');
    assert.equal(await s.store.readPublicSavedThread(post.id, s.deadline()), null);
    assert.equal(s.read(CONTROL).authors[post.handle], post.id);
    assert.equal(await s.reserve(next.lease, { ...post, id: 'a'.repeat(32) }, 'loss'), false);
    assert.equal(await s.reserve(next.lease, post, 'loss'), true);
    s.hooks.beforePut = undefined;
    release();
    await stale;
    assert.equal(await s.store.readPublicSavedThread(post.id, s.deadline()), null);
    assert.equal(await s.publish(post), true);
    assert.deepEqual(await Promise.all([s.settle(next.lease), s.settle(next.lease)]), ['gain', 'gain']);
    assert.equal(await s.commit(next.lease, 'gain'), 'loss');
  } finally {
    release();
  }
});
