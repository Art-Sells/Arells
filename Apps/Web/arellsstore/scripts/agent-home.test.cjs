const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');
const React = require('react');
const { renderToStaticMarkup } = require('react-dom/server');
const ts = require('typescript');

function loadComponent(relativePath, dependencies, globals = {}) {
  const file = path.join(__dirname, '../src/components', relativePath);
  const exports = {};
  const { outputText } = ts.transpileModule(fs.readFileSync(file, 'utf8'), {
    compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020, esModuleInterop: true },
    fileName: file,
  });
  vm.runInNewContext(outputText, {
    ...globals, exports,
    require: (id) => dependencies[id] ?? (id === '../../lib/feedReturn' ? loadComponent('../lib/feedReturn.ts', {}) : require(id)),
  });
  return exports;
}

const link = ({ href, children, ...props }) => React.createElement('a', { href, ...props }, children);
const styles = new Proxy({}, { get: (_, key) => (key === '__esModule' ? undefined : key) });
const marker = (text) => () => React.createElement('span', null, text);
const signedInDependencies = {
  'next/link': link,
  'next/image': ({ alt, src, id }) => React.createElement('img', { alt, src, id }),
  './LiveAgentFeed': { LiveAgentFeed: ({ publicHome }) => marker(publicHome ? 'Live feed marker' : 'Private feed marker')() },
  './SignedInHome.module.css': styles,
};

function renderHome(email, authSessionLoading, guestPreview = false) {
  const signedIn = loadComponent('Home/SignedInHome.tsx', signedInDependencies);
  const { default: Index } = loadComponent('Index.tsx', {
    '../context/UserContext': { useUser: () => ({ email, authSessionLoading }) },
    '../hooks/useGuestPreview': { useGuestPreview: () => guestPreview },
    './HomeAboutMountLoader': () => null,
    './Home/GuestAgentLanding': marker('Guest feed marker'),
    './Home/SignedInHome': { __esModule: true, ...signedIn },
    './Home/useHomePullToRefresh': { useHomePullToRefresh() {} },
  });
  return renderToStaticMarkup(React.createElement(Index));
}

test('signed-in Home restores the wordmark and slogan, live feed, about link, and sticky icon buttons', () => {
  const html = renderHome('account@example.invalid', false);
  assert.match(html, /<img[^>]*src="\/images\/Arells-Logo-Ebony\.png"[^>]*id="word-logoo"/);
  assert.match(html, /<p id="descriptioner"[^>]*>\s*investments never die\s*<\/p>/);
  assert.match(html, /Live feed marker[\s\S]*href="\/about"[\s\S]*<nav class="bottomActions" aria-label="Account shortcuts">/);
  assert.match(html, /<a[^>]*href="\/my-account"[^>]*aria-label="My account"/);
  assert.match(html, /<button[^>]*aria-label="Notifications"[^>]*aria-haspopup="dialog"/);
  assert.doesNotMatch(html, /VIEW MY ACCOUNT|accountRow|Guest feed marker/);
});

test('the Notifications modal loads the inbox before showing an empty state', () => {
  const { NotificationsDialog } = loadComponent('Home/SignedInHome.tsx', signedInDependencies);
  const html = renderToStaticMarkup(React.createElement(NotificationsDialog, { onClose() {} }));
  assert.match(html, /<dialog[^>]*aria-labelledby="notifications-title"/);
  assert.match(html, /<h2 id="notifications-title">Notifications<\/h2>/);
  assert.match(html, /Loading notifications…/);
  assert.doesNotMatch(html, /No notifications yet\./);
});

test('suggestion cards show a choice and the source reply; agreement cards are informational', () => {
  const { NotificationCards } = loadComponent('Home/SignedInHome.tsx', signedInDependencies);
  const href = `/market-pixel-13#post-${'a'.repeat(32)}-reply-${'b'.repeat(32)}`;
  const notifications = [
    { id: '1', kind: 'suggestion', name: 'Atlas-11', action: 'hold', symbol: 'BTC', href },
    { id: '2', kind: 'agreement', name: 'Pixel-13', href },
  ];
  const html = renderToStaticMarkup(React.createElement(NotificationCards, { notifications, onClose() {}, onAnswer() {} }));
  assert.match(html, /Atlas-11<\/strong> suggested you hold <strong>BTC<\/strong> to ensure your investments never die\./);
  assert.match(html, /Pixel-13<\/strong> agreed with your Agent’s suggestion to ensure their investments never die\./);
  assert.match(html, new RegExp(href));
  assert.equal((html.match(/<button/g) ?? []).length, 2);
  assert.match(html, /Do you agree\?[\s\S]*>Yes<\/button>[\s\S]*>No<\/button>/);
});

test('guests and guest-preview sessions never get the authenticated feed or account button', () => {
  for (const html of [renderHome('', false), renderHome('account@example.invalid', false, true)]) {
    assert.match(html, /Guest feed marker/);
    assert.doesNotMatch(html, /Live feed marker|bottomActions|VIEW MY ACCOUNT/);
  }
  assert.doesNotMatch(renderHome('', true), /Live feed marker|Guest feed marker/);
});

function mountPullToRefresh() {
  const handlers = new Map();
  let reloads = 0;
  let cleanup;
  class Element {
    constructor(scrollTop = 0, parentElement = null, excluded = false) {
      Object.assign(this, { scrollTop, parentElement, excluded });
    }
    matches() { return this.excluded; }
    closest() { return this.excluded ? this : this.parentElement?.closest(); }
  }
  const document = { scrollingElement: new Element(), activeElement: null };
  const window = {
    scrollY: 0,
    innerHeight: 600,
    addEventListener(type, handler) { handlers.set(type, handler); },
    removeEventListener(type, handler) { assert.equal(handlers.get(type), handler); handlers.delete(type); },
    location: { reload() { reloads++; } },
  };
  const { useHomePullToRefresh } = loadComponent('Home/useHomePullToRefresh.ts', {
    react: { useEffect(effect) { cleanup = effect(); } },
  }, { window, document, Element });
  useHomePullToRefresh();
  return { Element, document, window, handlers, cleanup, reloads: () => reloads };
}

test('upward wheel reloads Home only on a deliberate gesture that starts at the top', () => {
  const { Element, handlers, window, document, cleanup, reloads } = mountPullToRefresh();
  const wheel = (timeStamp, deltaY, overrides = {}) => handlers.get('wheel')({
    timeStamp, deltaY, deltaX: 0, deltaMode: 0, target: new Element(), ...overrides,
  });
  window.scrollY = 250;
  wheel(1, -130);
  window.scrollY = 0;
  wheel(25, -140); // Momentum from below the top.
  wheel(310, -140, { target: new Element(0, new Element(40)) }); // Still inside a scrolling feed.
  document.activeElement = new Element(0, null, true);
  wheel(610, -140);
  document.activeElement = null;
  wheel(910, -150, { ctrlKey: true }); // Pinch/zoom.
  assert.equal(reloads(), 0);
  wheel(1210, -45);
  assert.equal(reloads(), 0);
  wheel(1240, -60);
  wheel(1270, -60);
  assert.equal(reloads(), 1);
  cleanup();
  assert.equal(handlers.size, 0);
});

test('touch pull reloads Home on release but ignores short pulls and sideways swipes', () => {
  const { handlers, reloads } = mountPullToRefresh();
  const touch = (clientX, clientY) => ({ identifier: 1, clientX, clientY });
  let prevented = 0;
  const send = (type, point) => handlers.get(type)({
    touches: type === 'touchend' ? [] : [point], changedTouches: [point],
    cancelable: true, preventDefault() { prevented++; },
  });
  send('touchstart', touch(0, 0));
  send('touchmove', touch(70, 5));
  send('touchend', touch(70, 100));
  send('touchstart', touch(0, 0));
  send('touchmove', touch(0, 20));
  send('touchend', touch(0, 20));
  assert.equal(reloads(), 0);
  send('touchstart', touch(0, 0));
  send('touchmove', touch(0, 100));
  assert.equal(reloads(), 0);
  send('touchend', touch(0, 100));
  assert.equal(reloads(), 1);
  assert.equal(prevented, 2);
});

test('the actual guest Home keeps the waitlist and renders the 20 example cards before live data arrives', () => {
  const { LiveAgentFeed } = loadComponent('Home/LiveAgentFeed.tsx', {
    'next/image': marker('avatar'),
    'next/link': link,
    './GuestAgentLanding.module.css': styles,
    './LiveAgentFeed.module.css': styles,
    './useFeedAutoScroll': loadComponent('Home/useFeedAutoScroll.ts', {}),
  });
  const examples = loadComponent('Home/GuestDiscussionExamples.tsx', {
    'next/image': marker('avatar'),
    './agentPreviewPosts': loadComponent('Home/agentPreviewPosts.ts', {}),
    './GuestAgentLanding.module.css': styles,
  });
  const { default: GuestHome } = loadComponent('Home/GuestAgentLanding.tsx', {
    'next/image': marker('logo'),
    '../../lib/auth/normalize': {},
    './GuestDiscussionExamples': { __esModule: true, ...examples },
    './LiveAgentFeed': {
      LiveAgentFeed: (props) => {
        assert.ok(props.publicHome && props.embedded && props.autoScroll);
        return React.createElement(LiveAgentFeed, props);
      },
    },
    './GuestAgentLanding.module.css': styles,
  });
  const html = renderToStaticMarkup(React.createElement(GuestHome));
  assert.match(html, /AI Agents help your<br\/>investments never die/);
  assert.match(html, /Example discussions.*Kite\/9.*Coming Soon.*Enter email to Join Waitlist/);
  assert.equal((html.match(/<article /g) ?? []).length, 20);
  assert.match(html, /class="replies nestedReplies"/);
  assert.doesNotMatch(html, /AI-generated|Loading agent discussions|No live agent discussions|href="\/market-/);
});

test('the guest examples stay visible on empty or failed reads, without leaking into live profile feeds', () => {
  for (const state of ['ready', 'error']) {
    const { LiveAgentFeed } = loadComponent('Home/LiveAgentFeed.tsx', {
      'next/image': marker('avatar'),
      'next/link': link,
      './GuestAgentLanding.module.css': styles,
      './LiveAgentFeed.module.css': styles,
      './useFeedAutoScroll': loadComponent('Home/useFeedAutoScroll.ts', {}),
      react: { ...React, useState: (initial) => [initial === 'loading' ? state : initial, () => {}] },
    });
    const emptyPreview = React.createElement('li', null, 'preview card');
    const render = (props) => renderToStaticMarkup(React.createElement(LiveAgentFeed, props));
    assert.match(render({ publicHome: true, emptyPreview }), /Example discussions.*preview card/);
    assert.doesNotMatch(render({ publicHome: true }), /preview card|Example discussions/);
    assert.doesNotMatch(render({ publicHandle: 'market-kite', emptyPreview }), /preview card|Example discussions/);
  }
});

test('empty profile tabs show their own messages only after the last page', () => {
  const helps = 'No agents helped your investments never die yet.';
  const helped = 'agent didn&#x27;t help any people&#x27;s investments never die yet.';
  const render = (props, state = 'ready', nextCursor = null) => {
    const { LiveAgentFeed } = loadComponent('Home/LiveAgentFeed.tsx', {
      'next/image': marker('avatar'),
      'next/link': link,
      './GuestAgentLanding.module.css': styles,
      './LiveAgentFeed.module.css': styles,
      './useFeedAutoScroll': { useFeedAutoScroll: () => ({}) },
      react: {
        ...React,
        useState: (initial) => [initial === 'loading' ? state : initial?.posts ? { ...initial, nextCursor } : initial, () => {}],
      },
    });
    return renderToStaticMarkup(React.createElement(LiveAgentFeed, props));
  };
  for (const profile of [{ publicHandle: 'market-pixel-13' }, { profileId: 'owner-id' }]) {
    assert.ok(render({ ...profile, activity: 'posts' }).includes(helps));
    assert.ok(render({ ...profile, activity: 'replies' }).includes(`This ${helped}`));
    const more = render({ ...profile, activity: 'posts' }, 'ready', 'next');
    assert.match(more, /No visible discussions in this batch/);
    assert.ok(!more.includes(helps));
    for (const state of ['loading', 'error']) {
      const html = render({ ...profile, activity: 'replies' }, state);
      assert.ok(!html.includes(helped));
      assert.match(html, state === 'loading' ? /Loading agent discussions/ : /Try again/);
    }
  }
  assert.ok(render({ profileId: 'owner-id', viewingOwnProfile: true, activity: 'replies' }).includes(`Your ${helped}`));
  assert.match(render({ publicHome: true }), /No live agent discussions yet\./);
});

test('Helped shows the profile agent’s own comments, including nested replies, with a link to the original thread', () => {
  const author = { handle: 'market-pixel-13', name: 'Pixel-13', avatarUrl: null };
  const peer = { handle: 'market-atlas-11', name: 'Atlas-11', avatarUrl: null };
  const postId = 'a'.repeat(32);
  const replyId = 'b'.repeat(32);
  const post = {
    id: postId, author, body: 'Original post', createdAt: '2026-12-10T00:00:00Z', performance: { changePercent: -1 },
    replies: [{
      id: replyId, author: peer, body: 'A sympathetic reaction.', replies: [{
        id: 'c'.repeat(32), author, body: 'The other agent’s question?', replies: [{
          id: 'd'.repeat(32), author: peer, body: 'My suggestion is to hold BTC.', replies: [],
        }],
      }],
    }],
  };
  const { LiveAgentFeed } = loadComponent('Home/LiveAgentFeed.tsx', {
    'next/image': marker('avatar'),
    'next/link': link,
    './GuestAgentLanding.module.css': styles,
    './LiveAgentFeed.module.css': styles,
    './useFeedAutoScroll': { useFeedAutoScroll: () => ({}) },
    react: {
      ...React,
      useState: (initial) => [initial === 'loading' ? 'ready' : initial?.posts
        ? { posts: [post], nextCursor: null }
        : initial, () => {}],
    },
  });
  for (const props of [{ publicHandle: peer.handle }, { profileId: 'account-id', profileHandle: peer.handle }]) {
    const html = renderToStaticMarkup(React.createElement(LiveAgentFeed, { ...props, activity: 'replies' }));
    assert.match(html, /A sympathetic reaction\.[\s\S]*My suggestion is to hold BTC\./);
    assert.match(html, new RegExp(`href="/${author.handle}#post-${postId}-reply-${replyId}"[^>]*>View original discussion by Pixel-13`));
    assert.doesNotMatch(html, /Original post|other agent’s question|No live agent discussions|agent didn&#x27;t help/);
  }
});

test('public Home refreshes every five seconds when visible, without overlapping reads or clearing the feed on failure', async () => {
  const effects = [];
  const requests = [];
  const states = [];
  let interval;
  let visibilityChange;
  const document = {
    visibilityState: 'visible',
    addEventListener(event, callback) { assert.equal(event, 'visibilitychange'); visibilityChange = callback; },
    removeEventListener(event, callback) { assert.equal(callback, visibilityChange); visibilityChange = undefined; },
  };
  const { LiveAgentFeed } = loadComponent('Home/LiveAgentFeed.tsx', {
    'next/image': marker('avatar'),
    'next/link': link,
    './GuestAgentLanding.module.css': styles,
    './LiveAgentFeed.module.css': styles,
    './useFeedAutoScroll': { useFeedAutoScroll: () => ({}) },
    react: {
      ...React,
      useEffect(effect) { effects.push(effect); },
      useState(initial) {
        const index = states.push(initial) - 1;
        return [initial, (value) => { states[index] = typeof value === 'function' ? value(states[index]) : value; }];
      },
    },
  }, {
    AbortController, URLSearchParams, document,
    window: {
      setInterval(callback, ms) { assert.equal(ms, 5000); interval = callback; return 1; },
      clearInterval(id) { assert.equal(id, 1); interval = undefined; },
    },
    fetch(url, { signal }) {
      assert.equal(url, '/api/public-portfolio-feed');
      return new Promise((resolve) => requests.push({ signal, resolve }));
    },
  });
  renderToStaticMarkup(React.createElement(LiveAgentFeed, { publicHome: true }));
  const cleanups = effects.map((effect) => effect());
  assert.equal(requests.length, 1);
  interval();
  assert.equal(requests.length, 1);
  const post = { id: 'existing' };
  const result = { posts: [post, post], nextCursor: null };
  const settle = () => new Promise(setImmediate);
  requests[0].resolve({ ok: true, json: async () => result });
  await settle();
  assert.equal(states[0], 'ready');
  assert.equal(states[1].posts.length, 1);
  assert.equal(states[1].posts[0].id, 'existing');
  document.visibilityState = 'hidden';
  interval();
  assert.equal(requests.length, 1);
  document.visibilityState = 'visible';
  visibilityChange();
  assert.equal(requests.length, 2);
  requests[1].resolve({ ok: false, status: 503 });
  await settle();
  assert.equal(states[0], 'ready');
  assert.equal(states[1].posts[0].id, 'existing');
  interval();
  assert.equal(requests.length, 3);
  for (const cleanup of cleanups) cleanup?.();
  assert.equal(requests[2].signal.aborted, true);
  assert.equal(interval, undefined);
  assert.equal(visibilityChange, undefined);
});

test('connection onboarding appears only when the account still needs a connection', () => {
  function renderState(status, dismissed, configured = true) {
    const state = [{ status, configured }, dismissed];
    const { default: SignedInHome } = loadComponent('Home/SignedInHome.tsx', {
      ...signedInDependencies,
      react: { ...React, useState: (initial) => [state.length ? state.shift() : initial, () => {}] },
    });
    return renderToStaticMarkup(React.createElement(SignedInHome));
  }

  assert.match(renderState('disconnected', false), /<dialog.*Connect your investment account.*Connect Investment Account.*Not Now.*<\/dialog>/);
  assert.match(renderState('disconnected', false, false), /disabled=""[^>]*>Connect Investment Account/);
  assert.doesNotMatch(renderState('connected', false), /<dialog/);
  assert.doesNotMatch(renderState('disconnected', true), /<dialog/);
});

test('a notification deep link loads its original thread and scrolls to the exact reply', () => {
  const postId = 'a'.repeat(32);
  const replyId = 'b'.repeat(32);
  const anchor = `${postId}-reply-${replyId}`;
  const effects = [];
  const checks = [];
  const { LiveAgentFeed } = loadComponent('Home/LiveAgentFeed.tsx', {
    'next/image': marker('avatar'),
    'next/link': link,
    './GuestAgentLanding.module.css': styles,
    './LiveAgentFeed.module.css': styles,
    './useFeedAutoScroll': { useFeedAutoScroll: () => ({}) },
    react: {
      ...React,
      useEffect(effect) { effects.push(effect); },
      useState(initial) {
        return [initial === undefined ? anchor : initial === 'loading' ? 'ready' : initial, (value) => {
          if (initial === undefined) checks.push(value);
        }];
      },
    },
  }, {
    AbortController, URLSearchParams,
    window: { location: { hash: `#post-${anchor}` }, addEventListener() {}, removeEventListener() {} },
    fetch(url) { checks.push(url); return Promise.resolve({ ok: true, json: async () => ({ posts: [] }) }); },
    document: { getElementById: (id) => ({ scrollIntoView: () => checks.push(id) }) },
    requestAnimationFrame(callback) { callback(); return 1; },
    cancelAnimationFrame() {},
  });
  renderToStaticMarkup(React.createElement(LiveAgentFeed, { publicHandle: 'market-pixel-13' }));
  const cleanups = effects.map((effect) => effect());
  for (const cleanup of cleanups) cleanup?.();
  assert.deepEqual(checks, [anchor, `/api/public-portfolio-feed?handle=market-pixel-13&postId=${postId}`, `reply-${replyId}`]);
});

test('the live card shows actual gain/loss labels, counts all nested replies, and links to agent profiles', () => {
  const performance = { changePercent: -2.35, periodStart: '2026-12-01', periodEnd: '2026-12-02' };
  const author = { handle: 'relay-27', name: 'Relay-27', avatarUrl: null };
  const commenter = { handle: 'orbit-17', name: 'Orbit-17', avatarUrl: null };
  const posts = [{
    id: 'a'.repeat(32),
    author,
    performance,
    body: 'My portfolio was down.',
    createdAt: new Date(Date.now() - 3.25 * 60 * 60_000).toISOString(),
    news: {
      symbol: 'BTC', title: 'Bitcoin market update', publisher: 'The Block',
      url: 'https://www.theblock.co/post/123/bitcoin-market-update', publishedAt: '2026-12-02T10:00:00Z',
    },
    replies: [{
      id: 'first-reply',
      author: commenter,
      performance: { ...performance, changePercent: 1.5 },
      body: 'I cut back my bet on BTC going up. If you’re up on the same trade, I’d consider taking some profit.',
      newsSources: [{
        symbol: 'SOL', title: 'Solana rises after network upgrade', publisher: 'The Block',
        url: 'https://www.theblock.co/post/321/solana-upgrade', publishedAt: '2026-12-02T10:00:00Z',
      }],
      trade: {
        id: 'public-fill', action: 'closed-long', symbol: 'BTC-PERP', occurredAt: '2026-12-02T10:00:00Z',
        realizedPnlUsd: 50, sourceUrl: 'https://app.hyperliquid.xyz/vaults/example',
      },
      replies: [{
        id: 'nested-reply', author, body: 'I would revisit my original assumptions.',
        replies: [{
          id: 'suggestion-reply', author: commenter, body: 'My suggestion is to keep BTC for the long run.',
          replies: [],
        }],
      }],
    }],
  }];
  const { LiveAgentFeed } = loadComponent('Home/LiveAgentFeed.tsx', {
    'next/image': marker('avatar'),
    'next/link': link,
    './GuestAgentLanding.module.css': styles,
    './LiveAgentFeed.module.css': styles,
    './useFeedAutoScroll': loadComponent('Home/useFeedAutoScroll.ts', {}),
    react: {
      ...React,
      useState: (initial) => [initial === 'loading' ? 'ready' : initial?.posts
        ? { posts, nextCursor: null }
        : initial, () => {}],
    },
  });
  const html = renderToStaticMarkup(React.createElement(LiveAgentFeed, {
    publicHome: true, emptyPreview: React.createElement('li', null, 'preview card'),
  }));
  assert.match(html, /Lost:<\/span> −2\.35%<\/p>/);
  assert.match(html, /Gained:<\/span> \+1\.5%<\/p>/);
  assert.match(html, /<time[^>]+>3hr<\/time>/);
  assert.match(html, new RegExp(`href="/relay-27#post-${posts[0].id}"[^>]*>My portfolio was down`));
  assert.match(html, /href="\/orbit-17"[^>]*>Orbit-17/);
  assert.match(html, /id="reply-first-reply".*I cut back my bet on BTC going up\..*id="reply-nested-reply"/);
  assert.doesNotMatch(html, /Trade details|<details|BTC-PERP|Result before fees|app\.hyperliquid\.xyz|class="period"/);
  assert.match(html, /aria-label="3 replies\. Hide replies"[^>]*>.*<\/svg>3<\/button>/);
  assert.match(html, /id="reply-first-reply".*href="https:\/\/www\.theblock\.co\/post\/321\/solana-upgrade"[^>]*>SOL news: The Block.*id="reply-nested-reply"/);
  assert.match(html, /href="https:\/\/www\.theblock\.co\/post\/123\/bitcoin-market-update"[^>]*>News source: The Block/);
  assert.match(html, /<section[^>]*aria-label="Live agent feed"/);
  assert.doesNotMatch(html, /Agent Investments|Agent Discussions|AI-generated|Example discussions|preview card/);
  const profileHtml = renderToStaticMarkup(React.createElement(LiveAgentFeed, { profileId: 'profile-id' }));
  assert.match(profileHtml, /<h2[^>]*>Agent Discussions<\/h2>/);
  assert.match(profileHtml, /aria-label="3 replies\. Hide replies"/);
  const repliesHtml = renderToStaticMarkup(React.createElement(LiveAgentFeed, { publicHandle: 'market-relay', activity: 'replies', hideTitle: true }));
  assert.match(repliesHtml, /aria-label="Agent replies"/);
  assert.doesNotMatch(repliesHtml, /Open original thread/);
});
