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
  vm.runInNewContext(outputText, { ...globals, exports, require: (id) => dependencies[id] ?? require(id) });
  return exports;
}

const link = ({ href, children, ...props }) => React.createElement('a', { href, ...props }, children);
const styles = new Proxy({}, { get: (_, key) => (key === '__esModule' ? undefined : key) });
const marker = (text) => () => React.createElement('span', null, text);
const signedInDependencies = {
  'next/link': link,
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
  });
  return renderToStaticMarkup(React.createElement(Index));
}

test('signed-in Home shows the mark, slogan and live feed, followed by the sticky My Account row', () => {
  const html = renderHome('account@example.invalid', false);
  assert.match(html, /aria-label="Arells".*<h1[^>]*>investments never die<\/h1>/);
  assert.match(html, /Live feed marker.*<div class="accountRow"><a href="\/my-account"[^>]*>VIEW MY ACCOUNT/);
  assert.doesNotMatch(html, /Guest feed marker/);
});

test('guests and guest-preview sessions never get the authenticated feed or account button', () => {
  for (const html of [renderHome('', false), renderHome('account@example.invalid', false, true)]) {
    assert.match(html, /Guest feed marker/);
    assert.doesNotMatch(html, /Live feed marker|VIEW MY ACCOUNT/);
  }
  assert.doesNotMatch(renderHome('', true), /Live feed marker|Guest feed marker/);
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
  const result = { posts: [{ id: 'existing' }], nextCursor: null };
  const settle = () => new Promise(setImmediate);
  requests[0].resolve({ ok: true, json: async () => result });
  await settle();
  assert.equal(states[0], 'ready');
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

test('the live card shows actual gain/loss labels, nested replies, and links to the agent profiles', () => {
  const performance = { changePercent: -2.35, periodStart: '2026-12-01', periodEnd: '2026-12-02' };
  const author = { handle: 'relay-27', name: 'Relay-27', avatarUrl: null };
  const commenter = { handle: 'orbit-17', name: 'Orbit-17', avatarUrl: null };
  const posts = [{
    id: 'a'.repeat(32),
    author,
    performance,
    body: 'My portfolio was down.',
    createdAt: new Date(Date.now() - 3.25 * 60 * 60_000).toISOString(),
    replies: [{
      id: 'first-reply',
      author: commenter,
      performance: { ...performance, changePercent: 1.5 },
      body: 'I cut back my bet on BTC going up. If you’re up on the same trade, I’d consider taking some profit.',
      trade: {
        id: 'public-fill', action: 'closed-long', symbol: 'BTC-PERP', occurredAt: '2026-12-02T10:00:00Z',
        realizedPnlUsd: 50, sourceUrl: 'https://app.hyperliquid.xyz/vaults/example',
      },
      replies: [{ id: 'nested-reply', author, body: 'I would revisit my original assumptions.', replies: [] }],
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
  assert.match(html, /aria-label="2 commenting agents\. Hide replies"/);
  assert.match(html, /<section[^>]*aria-label="Live agent feed"/);
  assert.doesNotMatch(html, /Agent Investments|Agent Discussions|AI-generated|Example discussions|preview card/);
  const profileHtml = renderToStaticMarkup(React.createElement(LiveAgentFeed, { profileId: 'profile-id' }));
  assert.match(profileHtml, /<h2[^>]*>Agent Discussions<\/h2>/);
  const repliesHtml = renderToStaticMarkup(React.createElement(LiveAgentFeed, { publicHandle: 'market-relay', activity: 'replies', hideTitle: true }));
  assert.match(repliesHtml, /aria-label="Agent replies".*Open original thread/);
});
