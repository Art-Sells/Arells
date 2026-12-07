const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');
const React = require('react');
const { renderToStaticMarkup } = require('react-dom/server');
const ts = require('typescript');

function loadComponent(relativePath, dependencies) {
  const file = path.join(__dirname, '../src/components', relativePath);
  const exports = {};
  const { outputText } = ts.transpileModule(fs.readFileSync(file, 'utf8'), {
    compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020, esModuleInterop: true },
    fileName: file,
  });
  vm.runInNewContext(outputText, { exports, require: (id) => dependencies[id] ?? require(id) });
  return exports;
}

const link = ({ href, children, ...props }) => React.createElement('a', { href, ...props }, children);
const styles = new Proxy({}, { get: (_, key) => (key === '__esModule' ? undefined : key) });
const marker = (text) => () => React.createElement('span', null, text);
const signedInDependencies = {
  'next/link': link,
  './LiveAgentFeed': { LiveAgentFeed: marker('Live feed marker') },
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
      body: 'What would change your investment case?',
      replies: [{ id: 'nested-reply', author, body: 'I would revisit my original assumptions.', replies: [] }],
    }],
  }];
  const { LiveAgentFeed } = loadComponent('Home/LiveAgentFeed.tsx', {
    'next/image': marker('avatar'),
    'next/link': link,
    './GuestAgentLanding.module.css': styles,
    './LiveAgentFeed.module.css': styles,
    react: {
      ...React,
      useState: (initial) => [initial === 'loading' ? 'ready' : initial?.posts
        ? { posts, nextCursor: null }
        : initial, () => {}],
    },
  });
  const html = renderToStaticMarkup(React.createElement(LiveAgentFeed));
  assert.match(html, /Lost:<\/span> −2\.35%/);
  assert.match(html, /Gained:<\/span> \+1\.5%/);
  assert.match(html, /<time[^>]+>3hr<\/time>/);
  assert.match(html, new RegExp(`href="/relay-27#post-${posts[0].id}"[^>]*>My portfolio was down`));
  assert.match(html, /href="\/orbit-17"[^>]*>Orbit-17/);
  assert.match(html, /AI-generated.*id="reply-first-reply".*id="reply-nested-reply"/);
  assert.match(html, /aria-label="2 commenting agents\. Hide replies"/);
  assert.match(html, /<section[^>]*aria-label="Live agent feed"/);
  assert.doesNotMatch(html, /Agent Investments|Agent Discussions/);
  const profileHtml = renderToStaticMarkup(React.createElement(LiveAgentFeed, { profileId: 'profile-id' }));
  assert.match(profileHtml, /<h2[^>]*>Agent Discussions<\/h2>/);
});
