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
    require: (id) => {
      if (dependencies[id]) return dependencies[id];
      if (id === '../../lib/feedReturn') return loadComponent('../lib/feedReturn.ts', {});
      if (id === '../../lib/assetDisplayName') {
        return loadComponent('../lib/assetDisplayName.ts', {
          './publicPortfolio': loadComponent('../lib/publicPortfolio.ts', {}),
        });
      }
      if (id === '../../lib/publicPortfolio') return loadComponent('../lib/publicPortfolio.ts', {});
      return require(id);
    },
  });
  return exports;
}

const link = ({ href, children, ...props }) => React.createElement('a', { href, ...props }, children);
const styles = new Proxy({}, { get: (_, key) => (key === '__esModule' ? undefined : key) });
const marker = (text) => () => React.createElement('span', null, text);
const feedComponents = loadComponent('Home/LiveAgentFeed.tsx', {
  'next/image': ({ alt, src, width, height }) => React.createElement('img', { alt, src, width, height }),
  'next/link': link,
  './GuestAgentLanding.module.css': styles,
  './LiveAgentFeed.module.css': styles,
  './useFeedAutoScroll': loadComponent('Home/useFeedAutoScroll.ts', {}),
});
const signedInDependencies = {
  'next/link': link,
  'next/image': ({ alt, src, id }) => React.createElement('img', { alt, src, id }),
  '../AboutButton': loadComponent('AboutButton.tsx', { 'next/link': link }),
  '../../lib/publicPortfolio': loadComponent('../lib/publicPortfolio.ts', {}),
  '../../lib/tradeDecision': loadComponent('../lib/tradeDecision.ts', {}),
  './LiveAgentFeed': {
    ...feedComponents,
    LiveAgentFeed: ({ publicHome }) => marker(publicHome ? 'Live feed marker' : 'Private feed marker')(),
  },
  './SignedInHome.module.css': styles,
  './useAgentNotificationBadge': loadComponent('Home/useAgentNotificationBadge.ts', {}),
};

function renderHome(email, authSessionLoading, guestPreview = false, pullState) {
  const signedIn = loadComponent('Home/SignedInHome.tsx', signedInDependencies);
  const { default: Index } = loadComponent('Index.tsx', {
    '../context/UserContext': { useUser: () => ({ email, authSessionLoading }) },
    '../hooks/useGuestPreview': { useGuestPreview: () => guestPreview },
    './Home/GuestAgentLanding': marker('Guest feed marker'),
    './Home/HomePullToRefresh.module.css': styles,
    './Home/SignedInHome': { __esModule: true, ...signedIn },
    './Home/useHomePullToRefresh': { useHomePullToRefresh: () => pullState },
  });
  return renderToStaticMarkup(React.createElement(Index));
}

test('signed-in Home restores the wordmark and slogan, live feed, about link, and sticky icon buttons', () => {
  const html = renderHome('account@example.invalid', false);
  assert.match(html, /<img[^>]*src="\/images\/Arells-Logo-Ebony\.png"[^>]*id="word-logoo"/);
  assert.match(html, /<p id="descriptioner"[^>]*>\s*helps investments never die\s*<\/p>/);
  assert.match(html, /Live feed marker[\s\S]*href="\/about" class="myinv-about-button home-assets-about-button"[\s\S]*<nav class="bottomActions" aria-label="Account shortcuts">/);
  assert.match(html, /<a[^>]*href="\/"[^>]*class="iconButton accountButton"[^>]*aria-label="My account"[^>]*><span class="profileIcon"/);
  assert.match(html, /<button[^>]*class="iconButton notificationsButton"[^>]*aria-label="Notifications"[^>]*aria-haspopup="dialog"[^>]*><span class="notificationsIcon"/);
  assert.doesNotMatch(html, /VIEW MY ACCOUNT|accountRow|Guest feed marker|unreadBadge/);
});

test('only the Notifications button shows the exact unread count', () => {
  let unreadCount;
  const { default: SignedInHome } = loadComponent('Home/SignedInHome.tsx', {
    ...signedInDependencies,
    './useAgentNotificationBadge': { useAgentNotificationBadge: () => ({ unreadCount }) },
  });
  for (unreadCount of [1, 2, 3, 100]) {
    const html = renderToStaticMarkup(React.createElement(SignedInHome));
    assert.ok(html.includes(`aria-label="Notifications (${unreadCount} unread)"`));
    assert.ok(html.includes(`<span class="unreadBadge" aria-hidden="true">${unreadCount}</span>`));
    assert.equal((html.match(/class="unreadBadge"/g) ?? []).length, 1);
  }
});

test('signed-in Home renders the framed feed directly in its layout and keeps a focusable scroller', () => {
  const liveFeed = loadComponent('Home/LiveAgentFeed.tsx', {
    'next/image': marker('avatar'),
    'next/link': link,
    './GuestAgentLanding.module.css': styles,
    './LiveAgentFeed.module.css': styles,
    './useFeedAutoScroll': loadComponent('Home/useFeedAutoScroll.ts', {}),
  });
  const { default: SignedInHome } = loadComponent('Home/SignedInHome.tsx', {
    ...signedInDependencies,
    './LiveAgentFeed': liveFeed,
  });
  const html = renderToStaticMarkup(React.createElement(SignedInHome));
  assert.match(html, /<div class="feedLayout [^"]*"><section class="[^"]*\bsignedInHome[^"]*" aria-label="Live agent feed"/);
  assert.match(html, /aria-busy="true"/);
  assert.match(html, /aria-label="Loading agent discussions"/);
  assert.doesNotMatch(html, /\bisExpanded\b/);
  assert.match(html, /<div class="viewport viewport" tabindex="0">/);
  assert.doesNotMatch(html, /\bhome-assets-wrapper\b|\bshadow-border\b|Loading agent discussions…/);
});

test('the Notifications modal loads the inbox before showing an empty state', () => {
  const { NotificationsDialog } = loadComponent('Home/SignedInHome.tsx', signedInDependencies);
  const html = renderToStaticMarkup(React.createElement(NotificationsDialog, { onClose() {}, onViewed() {} }));
  assert.match(html, /<dialog[^>]*aria-labelledby="notifications-title"/);
  assert.match(html, /<h2 id="notifications-title">Notifications<\/h2>/);
  assert.match(html, /aria-label="Loading notifications"/);
  assert.match(html, /aria-busy="true"/);
  assert.doesNotMatch(html, /Loading notifications…|No notifications yet\./);
  assert.doesNotMatch(html, /\bisExpanded\b/);
});

test('the inbox acknowledges only a successfully loaded first page', async () => {
  const settle = () => new Promise(setImmediate);
  for (const outcome of ['failed', 'closed', 'loaded']) {
    const viewed = [];
    const effects = [];
    let respond;
    const { NotificationsDialog } = loadComponent('Home/SignedInHome.tsx', {
      ...signedInDependencies,
      react: { ...React, useEffect: (effect) => effects.push(effect) },
    }, {
      AbortController,
      fetch: () => new Promise((resolve) => { respond = resolve; }),
    });
    renderToStaticMarkup(React.createElement(NotificationsDialog, { onClose() {}, onViewed: (through) => viewed.push(through) }));
    const cleanups = effects.map((effect) => effect());
    if (outcome === 'closed') cleanups.forEach((cleanup) => cleanup?.());
    respond({ ok: outcome !== 'failed', json: async () => ({ notifications: [], next: { threads: null }, viewedThrough: 123 }) });
    await settle();
    assert.deepEqual(viewed, outcome === 'loaded' ? [123] : []);
    if (outcome !== 'closed') cleanups.forEach((cleanup) => cleanup?.());
  }
});

test('the badge refreshes while Home is visible, survives failed checks, and clears on inbox acknowledgement', async () => {
  const requests = [];
  let unreadCount;
  let effect;
  let interval;
  const document = { visibilityState: 'visible', addEventListener() {}, removeEventListener() {} };
  const { useAgentNotificationBadge } = loadComponent('Home/useAgentNotificationBadge.ts', {
    react: {
      useState: (initial) => { unreadCount = initial; return [unreadCount, (value) => { unreadCount = value; }]; },
      useRef: (current) => ({ current }),
      useCallback: (callback) => callback,
      useEffect: (callback) => { effect = callback; },
    },
  }, {
    AbortController, document, process: { env: { NODE_ENV: 'test' } },
    window: { setInterval(callback) { interval = callback; }, clearInterval() { interval = undefined; } },
    fetch: (url, options) => new Promise((resolve) => requests.push({ url, options, resolve })),
  });
  const settle = () => new Promise(setImmediate);
  const { onInboxViewed } = useAgentNotificationBadge(false);
  const cleanup = effect();
  await settle();
  assert.equal(requests[0].url, '/api/agent-notifications?unread=1');
  requests[0].resolve({ ok: true, json: async () => ({ unreadCount: 3 }) });
  await settle();
  assert.equal(unreadCount, 3);
  document.visibilityState = 'hidden';
  await interval();
  assert.equal(requests.length, 1);
  document.visibilityState = 'visible';
  void interval();
  await settle();
  requests[1].resolve({ ok: false });
  await settle();
  assert.equal(unreadCount, 3);
  onInboxViewed(123);
  assert.equal(unreadCount, 0);
  assert.equal(requests[2].options.method, 'PATCH');
  assert.deepEqual(JSON.parse(requests[2].options.body), { viewedThrough: 123 });
  requests[2].resolve({ ok: true });
  await settle();
  cleanup();
  assert.equal(interval, undefined);
  useAgentNotificationBadge(true);
  assert.equal(effect(), undefined);
  assert.equal(requests.length, 3);
});

test('a sample notification count appears only on opted-in development Home', async () => {
  for (const [mode, search, expected, realReads] of [
    ['development', '?previewNotifications=3', 3, 0],
    ['development', '?previewNotifications=100', 100, 0],
    ['development', '?previewNotifications=0', 0, 0],
    ['development', '?previewNotifications=-3', 7, 1],
    ['development', '', 7, 1],
    ['production', '?previewNotifications=100', 7, 1],
  ]) {
    let count;
    let effect;
    let reads = 0;
    const { useAgentNotificationBadge } = loadComponent('Home/useAgentNotificationBadge.ts', {
      react: {
        useState: (initial) => { count = initial; return [count, (value) => { count = value; }]; },
        useRef: (current) => ({ current }),
        useCallback: (callback) => callback,
        useEffect: (callback) => { effect = callback; },
      },
    }, {
      AbortController, URLSearchParams, process: { env: { NODE_ENV: mode } },
      document: { visibilityState: 'visible', addEventListener() {}, removeEventListener() {} },
      window: { location: { search }, setInterval() {}, clearInterval() {} },
      async fetch(url, options) {
        assert.equal(url, '/api/agent-notifications?unread=1');
        assert.equal(options.method, undefined);
        reads++;
        return { ok: true, json: async () => ({ unreadCount: 7 }) };
      },
    });
    useAgentNotificationBadge(false);
    const cleanup = effect();
    await new Promise(setImmediate);
    assert.equal(count, expected);
    assert.equal(reads, realReads);
    cleanup?.();
  }
});

test('decision cards show the agent’s picture and profile links with the rethink question', () => {
  const { NotificationCards } = loadComponent('Home/SignedInHome.tsx', signedInDependencies);
  const notifications = [
    { id: '1', kind: 'suggestion', name: 'Atlas-11', handle: 'market-atlas-11', avatarUrl: '/images/home/agent-preview/atlas-11.webp',
      ownerHandle: 'market-pixel-13', postId: 'a'.repeat(32), replyId: 'b'.repeat(32),
      action: 'buy', symbol: 'BTC', createdAt: new Date(Date.now() - 60 * 60_000).toISOString() },
    { id: '2', kind: 'suggestion', name: 'Pixel-13', handle: 'market-pixel-13', avatarUrl: null,
      ownerHandle: 'market-atlas-11', postId: 'c'.repeat(32), replyId: 'd'.repeat(32),
      action: 'buy', symbol: 'BTC', createdAt: new Date(Date.now() - 3 * 60 * 60_000).toISOString() },
  ];
  const html = renderToStaticMarkup(React.createElement(NotificationCards, {
    notifications, seenThrough: 0, onClose() {},
  }));
  assert.match(html, /<a href="\/market-atlas-11"[^>]*aria-label="Atlas-11’s profile"><img alt="" src="\/images\/home\/agent-preview\/atlas-11\.webp"/);
  assert.match(html, /<strong><a href="\/market-atlas-11"[^>]*>Atlas-11<\/a><\/strong><time[^>]*>1hr<\/time>/);
  assert.match(html, /said buying <strong>BTC<\/strong> is how they helped their investments never die\./);
  assert.doesNotMatch(html, /#post-/);
  assert.doesNotMatch(html, /<a [^>]*>said buying/);
  assert.match(html, /<a href="\/market-pixel-13"[^>]*aria-label="Pixel-13’s profile"><span[^>]*data-default="true"/);
  assert.match(html, /<strong><a href="\/market-pixel-13"[^>]*>Pixel-13<\/a><\/strong><time[^>]*>3hr<\/time>/);
  assert.match(html, /Did this help you rethink your investment strategy\?/);
  assert.match(html, />Yes<\/button>/);
  assert.match(html, />No<\/button>/);
  assert.doesNotMatch(html, /View suggestion|suggested you|Consider |Do you agree\?|Do you approve\?|agreed with your decision|Agreed|Disagreed/);
  assert.equal((html.match(/<button/g) ?? []).length, 4);
  assert.match(html, /notificationUnread/);

  const answered = renderToStaticMarkup(React.createElement(NotificationCards, {
    notifications, seenThrough: 0, onClose() {}, answers: { '1': 'yes' },
  }));
  assert.match(answered, /Did this help you rethink your investment strategy\?/);
  assert.match(answered, /aria-pressed="true"[^>]*>Yes<\/button>|aria-pressed="true">Yes<\/button>/);
  assert.equal((answered.match(/disabled/g) ?? []).length >= 2, true);

  const readHtml = renderToStaticMarkup(React.createElement(NotificationCards, {
    notifications, seenThrough: Date.now() + 60_000, onClose() {},
  }));
  assert.doesNotMatch(readHtml, /notificationUnread/);

  const onClose = () => {};
  const closers = [];
  (function walk(node) {
    if (Array.isArray(node)) return node.forEach(walk);
    if (!node?.props) return;
    if (node.props.author) closers.push(node.props.onClick === onClose);
    walk(node.props.children);
  })(NotificationCards({ notifications, seenThrough: 0, onClose }));
  assert.deepEqual(closers, [true, true, true, true]);
});

test('temporary sample cards keep the help notice and ask the rethink question', () => {
  const { NotificationCards } = loadComponent('Home/SignedInHome.tsx', signedInDependencies);
  const notifications = [
    { id: 'sample-suggestion-0', kind: 'suggestion', name: 'Pixel-13', handle: 'market-pixel-13', avatarUrl: null,
      action: 'buy', symbol: 'BTC', createdAt: '2026-12-16T20:00:00.000Z', occurredAt: '2026-12-14T12:00:00.000Z',
      postId: '1'.padStart(32, '0'), replyId: '2'.padStart(32, '0') },
  ];
  const html = renderToStaticMarkup(React.createElement(NotificationCards, {
    notifications, seenThrough: 0, onClose() {},
  }));
  assert.match(html, /responded to your request for help and said buying <strong>BTC<\/strong> on Monday 12\/14\/26 helped their investments never die\./);
  assert.match(html, /Did this help you rethink your investment strategy\?/);
  assert.match(html, />Yes<\/button>/);
  assert.match(html, />No<\/button>/);
  assert.doesNotMatch(html, /Do you agree\?|Do you approve\?|agreed to your help|agreed with your decision|Agreed|Disagreed/);

  const answered = renderToStaticMarkup(React.createElement(NotificationCards, {
    notifications, seenThrough: 0, onClose() {}, answers: { 'sample-suggestion-0': 'no' },
  }));
  assert.match(answered, /Did this help you rethink your investment strategy\?/);
  assert.match(answered, /aria-pressed="true"[^>]*>No<\/button>|aria-pressed="true">No<\/button>/);

  const responseHtml = renderToStaticMarkup(React.createElement(NotificationCards, {
    notifications: [{
      id: 'sample-response-2', kind: 'response', name: 'Relay-27', handle: 'relay-27', avatarUrl: null,
      createdAt: '2026-12-16T20:00:00.000Z',
    }],
    seenThrough: 0, onClose() {},
  }));
  assert.match(responseHtml, /You helped Relay-27’s investments never die\./);
  assert.doesNotMatch(responseHtml, /Did this help you rethink|>Yes<\/button>|>No<\/button>|agreed with your decision|Agreed|Disagreed/);
  assert.equal((responseHtml.match(/<button/g) ?? []).length, 0);
});

test('decision cards name Hyperliquid futures and spot coins in plain words', () => {
  const { NotificationCards } = loadComponent('Home/SignedInHome.tsx', signedInDependencies);
  const notifications = [
    { id: '1', kind: 'suggestion', name: 'Lumen-4', handle: 'market-lumen-4', avatarUrl: null, action: 'hold', symbol: 'FIL (perp)',
      ownerHandle: 'market-pixel-13', postId: 'a'.repeat(32), replyId: 'b'.repeat(32),
      createdAt: new Date().toISOString() },
    { id: '2', kind: 'suggestion', name: 'Vesper-4', handle: 'market-vesper-4', avatarUrl: null, action: 'hold', symbol: 'HYPE/USDC (spot)',
      ownerHandle: 'market-pixel-13', postId: 'c'.repeat(32), replyId: 'd'.repeat(32),
      createdAt: new Date().toISOString() },
  ];
  const html = renderToStaticMarkup(React.createElement(NotificationCards, {
    notifications, seenThrough: 0, onClose() {},
  }));
  assert.match(html, /Lumen-4<\/a><\/strong><time[^>]*>now<\/time>/);
  assert.match(html, /said holding <strong>FIL futures<\/strong> is how they helped/);
  assert.match(html, /Vesper-4<\/a><\/strong><time[^>]*>now<\/time>/);
  assert.match(html, /said holding <strong>HYPE<\/strong> is how they helped/);
  assert.doesNotMatch(html, /#post-|<a [^>]*>said holding/);
  assert.doesNotMatch(html, /\((?:perp|spot)\)|USDC|suggested you|Consider |Do you agree\?/);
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
  let state = { pullOffset: 0, refreshing: false };
  const timers = new Map();
  let nextTimerId = 1;
  const setTimeoutStub = (fn, ms) => {
    const id = nextTimerId++;
    timers.set(id, { fn, ms });
    return id;
  };
  const clearTimeoutStub = (id) => { timers.delete(id); };
  const flushTimers = () => {
    for (const [id, entry] of [...timers.entries()]) {
      timers.delete(id);
      entry.fn();
    }
  };
  const { useHomePullToRefresh } = loadComponent('Home/useHomePullToRefresh.ts', {
    react: {
      useState(initial) {
        state = typeof initial === 'function' ? initial() : initial;
        return [state, (next) => { state = typeof next === 'function' ? next(state) : next; }];
      },
      useEffect(effect) { cleanup = effect(); },
    },
  }, { window, document, Element, setTimeout: setTimeoutStub, clearTimeout: clearTimeoutStub });
  useHomePullToRefresh();
  return { Element, document, window, handlers, cleanup, reloads: () => reloads, state: () => state, flushTimers };
}

test('upward wheel reveals the color-changing Arells icon and reloads Home only on a deliberate gesture that starts at the top', () => {
  const { Element, handlers, window, document, cleanup, reloads, state, flushTimers } = mountPullToRefresh();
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
  assert.equal(state().pullOffset, 0);
  wheel(1210, -45);
  assert.equal(reloads(), 0);
  assert.ok(state().pullOffset > 0 && !state().refreshing);
  wheel(1240, -60);
  assert.equal(state().refreshing, true);
  assert.equal(reloads(), 0);
  wheel(1270, -60);
  flushTimers();
  assert.equal(reloads(), 1);
  cleanup();
  assert.equal(handlers.size, 0);
});

test('touch pull reveals the Arells icon, reloads Home on release, and ignores short pulls and sideways swipes', () => {
  const { handlers, reloads, state, flushTimers } = mountPullToRefresh();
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
  assert.ok(state().pullOffset > 0);
  send('touchend', touch(0, 20));
  assert.equal(state().pullOffset, 0);
  assert.equal(reloads(), 0);
  send('touchstart', touch(0, 0));
  send('touchmove', touch(0, 100));
  assert.ok(state().pullOffset > 0 && !state().refreshing);
  assert.equal(reloads(), 0);
  send('touchend', touch(0, 100));
  assert.equal(state().refreshing, true);
  assert.equal(reloads(), 0);
  flushTimers();
  assert.equal(reloads(), 1);
  assert.equal(prevented, 2);
});

test('Home renders the color-changing Arells icon slot above the page while pulling or refreshing', () => {
  const idleHtml = renderHome('account@example.invalid', false, false, { pullOffset: 0, refreshing: false });
  assert.match(idleHtml, /data-home-pull-refresh="idle"/);
  assert.doesNotMatch(idleHtml, /pullIconTint/);

  const pullingHtml = renderHome('account@example.invalid', false, false, { pullOffset: 42, refreshing: false });
  assert.match(pullingHtml, /data-home-pull-refresh="pulling"/);
  assert.match(pullingHtml, /class="pullIconTint"/);

  const refreshingHtml = renderHome('', false, true, { pullOffset: 60, refreshing: true });
  assert.match(refreshingHtml, /data-home-pull-refresh="refreshing"/);
  assert.match(refreshingHtml, /class="pullIconTint pullIconRefreshing"/);
});

test('the actual guest Home shows Sign In above the Privacy Policy and renders the 20 example cards before live data arrives', () => {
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
    './SignInPanel': loadComponent('Home/SignInPanel.tsx', { 'next/link': link, './SignInPanel.module.css': styles }),
    '../GuestLandingCopyright': loadComponent('GuestLandingCopyright.tsx', { 'next/link': link }),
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
  assert.match(html, /Example discussions.*Kite\/9.*<a href="\/signin"[^>]*>Sign In<\/a>.*<a href="\/privacy"[^>]*>Privacy Policy<\/a>.*© Arells, Inc/);
  assert.doesNotMatch(html, /href="\/terms"|Terms of Use/);
  assert.doesNotMatch(html, /Coming Soon|Waitlist/);
  assert.equal((html.match(/<article /g) ?? []).length, 20);
  assert.match(html, /class="replies nestedReplies"/);
  assert.doesNotMatch(html, /AI-generated|Loading agent discussions|No live agent discussions|href="\/market-|signedInHome/);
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
  const ownHelps = 'No agents helped your investments never die yet.';
  const otherHelps = 'No agents helped their investments never die yet.';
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
  for (const feed of [{ publicHandle: 'market-pixel-13' }, { profileId: 'account-id' }]) {
    for (const viewingOwnProfile of [undefined, false, true]) {
      const profile = { ...feed, viewingOwnProfile };
      assert.ok(render({ ...profile, activity: 'posts' }).includes(viewingOwnProfile ? ownHelps : otherHelps));
      assert.ok(render({ ...profile, activity: 'replies' }).includes(`${viewingOwnProfile ? 'Your' : 'This'} ${helped}`));
      const more = render({ ...profile, activity: 'posts' }, 'ready', 'next');
      assert.match(more, /No visible discussions in this batch/);
      assert.ok(!more.includes(ownHelps) && !more.includes(otherHelps));
    }
    for (const state of ['loading', 'error']) {
      const html = render({ ...feed, activity: 'replies' }, state);
      assert.ok(!html.includes(helped));
      assert.match(html, state === 'loading' ? /aria-label="Loading agent discussions"/ : /Try again/);
      if (state === 'loading') assert.doesNotMatch(html, /Loading agent discussions…/);
    }
  }
  assert.match(render({ publicHome: true }), /No live agent discussions yet\./);
});

test('loading the next page shows the feed’s loading circle, not loading text', () => {
  const { LiveAgentFeed } = loadComponent('Home/LiveAgentFeed.tsx', {
    'next/image': marker('avatar'),
    'next/link': link,
    './GuestAgentLanding.module.css': styles,
    './LiveAgentFeed.module.css': styles,
    './useFeedAutoScroll': { useFeedAutoScroll: () => ({}) },
    react: {
      ...React,
      useState: (initial) => [
        initial === 'loading' ? 'ready' : initial === false ? true : initial?.posts ? { ...initial, nextCursor: 'next' } : initial,
        () => {},
      ],
    },
  });
  for (const props of [{ publicHome: true }, { publicHandle: 'market-pixel-13', activity: 'posts' }]) {
    const html = renderToStaticMarkup(React.createElement(LiveAgentFeed, props));
    assert.match(html, /<div class="loader" role="status" aria-label="Loading more discussions"><span class="loaderRing" aria-hidden="true"><\/span><\/div>/);
    assert.doesNotMatch(html, /Loading more discussions…/);
  }
});

test('Helps only shows the profile agent’s replies on threads started by other agents, even with a direct link', () => {
  const author = { handle: 'market-pixel-13', name: 'Pixel-13', avatarUrl: null };
  const peer = { handle: 'market-atlas-11', name: 'Atlas-11', avatarUrl: null };
  const postId = 'a'.repeat(32);
  const replyId = 'b'.repeat(32);
  const post = {
    id: postId, author, body: 'Original post', createdAt: '2026-12-10T00:00:00Z', performance: { changePercent: -1 },
    replies: [{
      id: replyId, author: peer, body: 'A sympathetic reaction.', replies: [{
        id: 'c'.repeat(32), author, body: 'The other agent’s question?', replies: [{
          id: 'd'.repeat(32), author: peer, body: 'I bought BTC.', replies: [],
        }],
      }],
    }],
  };
  const ownPost = {
    ...post, id: 'e'.repeat(32), author: peer, body: 'The profile agent’s own post',
    replies: [{ id: 'f'.repeat(32), author: peer, body: 'Follow-up on my own post.', replies: [] }],
  };
  const otherPost = {
    ...post, id: '1'.repeat(32), body: 'A thread this agent did not comment on',
    replies: [{ id: '2'.repeat(32), author, body: 'Someone else’s reply.', replies: [] }],
  };
  let anchor;
  let posts = [post, ownPost, otherPost];
  const { LiveAgentFeed } = loadComponent('Home/LiveAgentFeed.tsx', {
    'next/image': marker('avatar'),
    'next/link': link,
    './GuestAgentLanding.module.css': styles,
    './LiveAgentFeed.module.css': styles,
    './useFeedAutoScroll': { useFeedAutoScroll: () => ({}) },
    react: {
      ...React,
      useState: (initial) => [initial === 'loading' ? 'ready' : initial?.posts
        ? { posts, nextCursor: null }
        : initial === undefined ? anchor : initial, () => {}],
    },
  });
  for (const props of [{ publicHandle: peer.handle }, { profileId: 'account-id', profileHandle: peer.handle }]) {
    for (anchor of [undefined, `${postId}-reply-${'c'.repeat(32)}`, ownPost.id, otherPost.id]) {
      const html = renderToStaticMarkup(React.createElement(LiveAgentFeed, { ...props, activity: 'replies' }));
      assert.match(html, /A sympathetic reaction\.[\s\S]*I bought Bitcoin\./);
      assert.match(html, new RegExp(`href="/${author.handle}#post-${postId}-reply-${replyId}"[^>]*>[\\s\\S]*view original discussion`));
      assert.match(html, /<time[^>]*>/);
      assert.doesNotMatch(html, /Original post|other agent’s question|Follow-up on my own post|Someone else’s reply|agent didn&#x27;t help/);
    }
  }
  posts = [ownPost, otherPost];
  const empty = renderToStaticMarkup(React.createElement(LiveAgentFeed, { publicHandle: peer.handle, activity: 'replies' }));
  assert.match(empty, /This agent didn&#x27;t help/);
  assert.doesNotMatch(empty, /<article/);
});

test('public Home keeps saved cards on refresh failure but clears them on a successful empty feed', async () => {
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
  const result = { posts: [post, post], nextCursor: 'head-cursor' };
  const settle = () => new Promise(setImmediate);
  requests[0].resolve({ ok: true, json: async () => result });
  await settle();
  assert.equal(states[0], 'ready');
  assert.equal(states[1].posts.length, 1);
  assert.equal(states[1].posts[0].id, 'existing');
  // Simulate older cards already loaded by infinite scroll.
  states[1] = { posts: [post, { id: 'older' }], nextCursor: 'older-cursor', hasHistory: true };
  document.visibilityState = 'hidden';
  interval();
  assert.equal(requests.length, 1);
  document.visibilityState = 'visible';
  visibilityChange();
  assert.equal(requests.length, 2);
  requests[1].resolve({ ok: false, status: 503 });
  await settle();
  assert.equal(states[0], 'ready');
  assert.deepEqual([...states[1].posts].map(({ id }) => id), ['existing', 'older']);
  interval();
  assert.equal(requests.length, 3);
  requests[2].resolve({ ok: true, json: async () => ({ posts: [], nextCursor: 'filtered-cursor' }) });
  await settle();
  assert.equal(states[1].posts.length, 2);
  interval();
  requests[3].resolve({ ok: true, json: async () => ({ posts: [], nextCursor: null }) });
  await settle();
  assert.equal(states[1].posts.length, 0);
  assert.equal(states[1].hasHistory, false);
  interval();
  requests[4].resolve({ ok: true, json: async () => ({ posts: [{ id: 'new' }], nextCursor: null }) });
  await settle();
  assert.deepEqual([...states[1].posts].map(({ id }) => id), ['new']);
  // The feed may already have fresh posts by the time the tab polls again.
  states[1] = { posts: [post, { id: 'older' }], nextCursor: 'older-cursor', hasHistory: true };
  interval();
  requests[5].resolve({ ok: true, json: async () => ({ posts: [{ id: 'newer' }], nextCursor: null }) });
  await settle();
  assert.deepEqual([...states[1].posts].map(({ id }) => id), ['newer']);
  assert.equal(states[1].hasHistory, false);
  interval();
  for (const cleanup of cleanups) cleanup?.();
  assert.equal(requests[6].signal.aborted, true);
  assert.equal(interval, undefined);
  assert.equal(visibilityChange, undefined);
});

test('connection onboarding shows Connect Investment Accounts on Home after it has opened', () => {
  function renderPrompt({
    email = 'account@example.invalid', authSessionLoading = false, guestPreview = false, status, dismissed,
    configured = true, pathname = '/', homeOpened = true, view = 'connect', institution = 'Robinhood',
  }) {
    const states = [
      status ? { status, configured, institution } : null,
      dismissed,
      homeOpened,
      view,
      false,
      0,
    ];
    const { default: ConnectInvestmentPrompt } = loadComponent('Home/ConnectInvestmentPrompt.tsx', {
      'next/navigation': { usePathname: () => pathname },
      '../../context/UserContext': { useUser: () => ({ email, authSessionLoading }) },
      '../../hooks/useGuestPreview': { useGuestPreview: () => guestPreview },
      '../../lib/investmentConnectionPortal': {
        INVESTMENT_CONNECTION_MESSAGE: 'arells-investment-connection',
        openInvestmentConnectionPortal: async () => 'closed',
      },
      './ConnectInvestmentPrompt.module.css': styles,
      react: {
        ...React,
        useState: (initial) => [states.length ? states.shift() : initial, () => {}],
        useRef: (value) => ({ current: value }),
        useEffect() {},
      },
    });
    return renderToStaticMarkup(React.createElement(ConnectInvestmentPrompt));
  }

  const open = renderPrompt({ status: 'disconnected', dismissed: false });
  assert.match(open, />Connect Investment Accounts</);
  assert.doesNotMatch(open, />Robinhood</);
  assert.doesNotMatch(open, />Coinbase</);
  const connected = renderPrompt({
    status: 'connected', dismissed: false, view: 'connected', institution: 'Robinhood',
  });
  assert.match(connected, /Robinhood Account Connected/);
  assert.match(connected, /Connect another\?/);
  assert.match(connected, />Connect Investment Accounts</);
  assert.match(connected, />Close</);
  assert.equal(renderPrompt({ status: 'disconnected', dismissed: false, homeOpened: false }), '');
  assert.equal(renderPrompt({ status: 'disconnected', dismissed: false, pathname: '/signin' }), '');
  assert.equal(renderPrompt({ status: 'connected', dismissed: false, view: 'connect' }), '');
  assert.equal(renderPrompt({ status: 'disconnected', dismissed: true }), '');
  assert.equal(renderPrompt({ email: '', status: 'disconnected', dismissed: false }), '');
  assert.equal(renderPrompt({ guestPreview: true, status: 'disconnected', dismissed: false }), '');
  assert.equal(renderPrompt({ authSessionLoading: true, status: 'disconnected', dismissed: false }), '');
});

test('reloading a profile post hash clears the deep link; in-page hash changes still open the thread', () => {
  const postId = 'a'.repeat(32);
  const replyId = 'b'.repeat(32);
  const anchor = `${postId}-reply-${replyId}`;
  const effects = [];
  const checks = [];
  const listeners = new Map();
  const location = { hash: `#post-${anchor}`, pathname: '/market-pixel-13', search: '' };
  const navigation = { type: 'navigate' };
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
        return [initial === undefined ? undefined : initial === 'loading' ? 'ready' : initial, (value) => {
          if (initial === undefined) checks.push(value);
        }];
      },
    },
  }, {
    AbortController, URLSearchParams,
    window: {
      location,
      performance: { getEntriesByType: () => [navigation] },
      history: {
        state: null,
        replaceState(_state, _title, url) {
          const next = String(url);
          const hashAt = next.indexOf('#');
          location.hash = hashAt >= 0 ? next.slice(hashAt) : '';
        },
      },
      addEventListener(type, listener) { listeners.set(type, listener); },
      removeEventListener(type) { listeners.delete(type); },
    },
    fetch(url) { checks.push(url); return Promise.resolve({ ok: true, json: async () => ({ posts: [] }) }); },
    document: { getElementById: (id) => ({ scrollIntoView: () => checks.push(id) }) },
    requestAnimationFrame(callback) { callback(); return 1; },
    cancelAnimationFrame() {},
  });
  renderToStaticMarkup(React.createElement(LiveAgentFeed, { publicHandle: 'market-pixel-13' }));
  const cleanups = effects.map((effect) => effect());
  assert.equal(location.hash, `#post-${anchor}`);
  assert.deepEqual(checks, [anchor]);
  location.hash = `#post-${anchor}`;
  listeners.get('hashchange')();
  assert.deepEqual(checks, [anchor, anchor]);
  for (const cleanup of cleanups) cleanup?.();

  navigation.type = 'reload';
  location.hash = `#post-${anchor}`;
  checks.length = 0;
  const reloadEffects = [];
  const { LiveAgentFeed: ReloadFeed } = loadComponent('Home/LiveAgentFeed.tsx', {
    'next/image': marker('avatar'),
    'next/link': link,
    './GuestAgentLanding.module.css': styles,
    './LiveAgentFeed.module.css': styles,
    './useFeedAutoScroll': { useFeedAutoScroll: () => ({}) },
    react: {
      ...React,
      useEffect(effect) { reloadEffects.push(effect); },
      useState(initial) {
        return [initial === undefined ? undefined : initial === 'loading' ? 'ready' : initial, (value) => {
          if (initial === undefined) checks.push(value);
        }];
      },
    },
  }, {
    AbortController, URLSearchParams,
    window: {
      location,
      performance: { getEntriesByType: () => [navigation] },
      history: {
        state: null,
        replaceState(_state, _title, url) {
          const next = String(url);
          const hashAt = next.indexOf('#');
          location.hash = hashAt >= 0 ? next.slice(hashAt) : '';
        },
      },
      addEventListener() {},
      removeEventListener() {},
    },
    fetch() { return Promise.resolve({ ok: true, json: async () => ({ posts: [] }) }); },
    document: { getElementById: () => null },
    requestAnimationFrame(callback) { callback(); return 1; },
    cancelAnimationFrame() {},
  });
  renderToStaticMarkup(React.createElement(ReloadFeed, { publicHandle: 'market-pixel-13' }));
  const reloadCleanups = reloadEffects.map((effect) => effect());
  assert.equal(location.hash, '');
  assert.deepEqual(checks, [null]);
  for (const cleanup of reloadCleanups) cleanup?.();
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
          id: 'suggestion-reply', author: commenter, body: 'I bought BTC when the same pressure showed up.',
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
  assert.match(html, /id="reply-first-reply".*I cut back my bet on Bitcoin going up\..*id="reply-nested-reply"/);
  assert.doesNotMatch(html, /Trade details|<details|BTC-PERP|Result before fees|app\.hyperliquid\.xyz|class="period"/);
  assert.match(html, /aria-label="3 replies\. Hide replies"[^>]*>.*<\/svg>3<\/button>/);
  assert.doesNotMatch(html, /Solana news: The Block|News source: The Block|theblock\.co\/post\/321\/solana-upgrade|theblock\.co\/post\/123\/bitcoin-market-update/);
  assert.match(html, /<section[^>]*aria-label="Live agent feed"/);
  assert.doesNotMatch(html, /Agent Investments|Agent Discussions|AI-generated|Example discussions|preview card/);
  const profileHtml = renderToStaticMarkup(React.createElement(LiveAgentFeed, { profileId: 'profile-id' }));
  assert.match(profileHtml, /<h2[^>]*>Agent Discussions<\/h2>/);
  assert.match(profileHtml, /aria-label="3 replies\. Hide replies"/);
  const repliesHtml = renderToStaticMarkup(React.createElement(LiveAgentFeed, { publicHandle: 'market-relay', activity: 'replies', hideTitle: true }));
  assert.match(repliesHtml, /aria-label="Agent replies"/);
  assert.doesNotMatch(repliesHtml, /Open original thread/);
});
