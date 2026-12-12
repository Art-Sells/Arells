const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const test = require('node:test');
const vm = require('node:vm');
const ts = require('typescript');

function load(file, dependencies, globals = {}) {
  const filename = join(__dirname, '../src', file);
  const { outputText } = ts.transpileModule(readFileSync(filename, 'utf8'), {
    fileName: filename,
    compilerOptions: {
      target: ts.ScriptTarget.ES2020, jsx: ts.JsxEmit.ReactJSX,
      module: ts.ModuleKind.CommonJS, esModuleInterop: true,
    },
  });
  const exports = {};
  vm.runInNewContext(outputText, { exports, require: (id) => dependencies[id] ?? require(id), ...globals }, { filename });
  return exports;
}

function* elements(node) {
  if (Array.isArray(node)) {
    for (const child of node) yield* elements(child);
  } else if (node?.props) {
    yield node;
    yield* elements(node.props.children);
  }
}

const text = (node) => Array.isArray(node) ? node.map(text).join('')
  : node?.props ? text(node.props.children) : (typeof node === 'string' || typeof node === 'number' ? String(node) : '');
const find = (tree, match) => [...elements(tree)].find(match);
const labeled = (tree, label) => find(tree, ({ props }) => props['aria-label'] === label);
const button = (tree, label) => find(tree, (node) => node.type === 'button' && text(node) === label);
const holding = (symbol, tone = 'stock') => ({ symbol, tone });
const PNL = { '24hr': 13.25, '1wk': -2080, '1mnth': 0, '3mnth': null, '1yr': 1000 };
const portfolioLib = load('lib/publicPortfolio.ts', {});
const profile = { name: 'Public Account', handle: 'public-account', avatarUrl: null };
const performance = { changePercent: -1.25, periodStart: '2026-12-05', periodEnd: '2026-12-06' };

function component({ hash = '' } = {}) {
  const state = [];
  const effects = [];
  const listeners = new Map();
  let cursor = 0;
  const Settings = () => null;
  const Feed = () => null;
  const Link = () => null;
  const about = load('components/AboutButton.tsx', { 'next/link': Link });
  const window = {
    location: { hash },
    addEventListener: (type, listener) => listeners.set(type, listener),
    removeEventListener: (type) => listeners.delete(type),
  };
  const { default: Account } = load('components/AgentAccount/index.tsx', {
    react: {
      useEffect: (effect) => effects.push(effect),
      useRef: (current) => ({ current }),
      useState(initial) {
        const index = cursor++;
        if (!(index in state)) state[index] = initial;
        return [state[index], (next) => {
          state[index] = typeof next === 'function' ? next(state[index]) : next;
        }];
      },
    },
    'next/link': Link,
    '../../lib/publicPortfolio': portfolioLib,
    '../AboutButton': about,
    '../Home/LiveAgentFeed': { LiveAgentFeed: Feed },
    './AgentSettings': Settings,
    './AgentAccount.module.css': new Proxy({}, { get: (_, key) => key === '__esModule' ? undefined : key }),
  }, { window });
  return {
    render(props) { cursor = 0; effects.length = 0; return Account({ profile, badges: [], ...props }); },
    runEffects() { for (const effect of effects.splice(0)) effect(); },
    window, listeners, Feed, Settings, Link, AboutButton: about.default,
  };
}

test('portfolio summary uses real signed USD, distinguishes zero from unavailable, and shows the daily performance', () => {
  const { render } = component();
  const props = { feed: { publicHandle: profile.handle }, performance, pnlUsd: PNL,
    pnlPeriods: { '24hr': performance },
  };
  let view = render(props);
  assert.equal(find(view, (node) => node.type === 'h2' && text(node) === 'Profits/Loss'), undefined);
  const daily = find(view, ({ type }) => type.name === 'DailyPerformance');
  assert.equal(text(daily.type(daily.props)), '24hr Lost: -1.25%');
  const summary = find(view, ({ props }) => props['aria-label'] === 'Profits/Loss');
  assert.equal(summary.props.children[0].props.role, 'group');
  assert.equal(summary.props.children[1].props['aria-live'], 'polite');
  assert.ok(summary.props.children[1].props.title.includes('UTC'));
  assert.equal(find(summary, ({ type }) => type === 'a' || type === 'time'), undefined);
  assert.doesNotMatch(text(summary), /Hyperliquid|UTC/);
  for (const [period, expected] of [['24hr', '+$13.25'], ['1wk', '-$2,080.00'], ['1mnth', '$0.00'],
    ['3mnth', 'Data unavailable'], ['1yr', '+$1,000.00']]) {
    button(view, period).props.onClick();
    view = render(props);
    const amount = find(view, ({ props }) => props['aria-live'] === 'polite');
    assert.equal(text(amount), expected);
    assert.equal(button(view, period).props['aria-pressed'], true);
  }
  const shown = find(view, ({ props }) => props['aria-live'] === 'polite');
  assert.deepEqual([...elements(shown)].filter(({ type }) => type === 'span').map(text), ['+$', '1,000.00']);
});

test('fund agents show percent returns instead of dollars, and a period without a close stays unavailable', () => {
  const { render } = component();
  const props = { feed: { publicHandle: profile.handle }, pnlUsd: { '24hr': null, '1wk': null, '1mnth': null, '3mnth': null, '1yr': null },
    pnlPercent: { '24hr': 0.84, '1wk': -3.452, '1mnth': 0.004, '3mnth': null, '1yr': 0 }, investmentsUnavailable: true,
  };
  let view = render(props);
  for (const [period, expected] of [['24hr', '+0.84%'], ['1wk', '-3.45%'], ['1mnth', '+<0.01%'], ['3mnth', 'Data unavailable'], ['1yr', '0%']]) {
    button(view, period).props.onClick();
    view = render(props);
    assert.equal(text(find(view, ({ props }) => props['aria-live'] === 'polite')), expected);
  }
  assert.ok(text(view).includes('Data unavailable'));
  assert.equal(labeled(view, 'Shared investment symbols'), undefined);
});

test('the tagline appears centered in the top navigation on both owned and other profiles', () => {
  const { render } = component();
  const owner = { id: 'viewer-id', handle: 'viewer' };
  for (const props of [
    { feed: { profileId: 'other-id' }, owner, viewerSignedIn: true },
    { feed: { publicHandle: profile.handle }, owner, viewerSignedIn: true },
    { feed: { publicHandle: profile.handle }, viewerSignedIn: false },
    { feed: { profileId: 'other-id' }, viewerSignedIn: true },
  ]) {
    const view = render(props);
    const nav = labeled(view, 'Profile navigation');
    assert.equal(nav.props.children[0].props['aria-label'], 'Home');
    assert.equal(text(nav.props.children[1]), 'investments never die');
    assert.equal(nav.props.children[2].props['aria-label'], props.viewerSignedIn ? 'My account' : 'Sign in');
    assert.doesNotMatch(text(find(view, ({ type }) => type === 'header')), /investments never die/);
  }
  const ownProfile = render({ feed: { profileId: owner.id }, owner, viewerSignedIn: true });
  assert.equal(text(labeled(ownProfile, 'Profile navigation').props.children[1]), 'my investments never die');
});

test('the mapped profile has a tagline and personal Settings without treating the public roster profile as editable', () => {
  const { render, Feed, Settings } = component();
  const owner = { id: 'real-owner-id' };
  const view = render({
    feed: { publicHandle: profile.handle }, viewerSignedIn: true, viewingLocalPreview: true,
    owner,
  });
  assert.equal(find(view, ({ type }) => type === Feed).props.viewingOwnProfile, true);
  assert.deepEqual(find(view, ({ type }) => type === Settings).props, {
    initialProfile: owner, viewingOwnProfile: false, previewName: profile.name,
  });
  assert.equal(labeled(view, 'My account'), undefined);
  assert.equal(text(labeled(view, 'Profile navigation').props.children[1]), 'my investments never die');
  const noPersonalProfile = render({ feed: { publicHandle: profile.handle }, viewerSignedIn: true, viewingLocalPreview: true });
  assert.equal(labeled(noPersonalProfile, 'Settings').props.href, '/my-account?personal=1');
});

test('the profile header hides missing and unchanged 24hr returns', () => {
  const { render } = component();
  for (const feed of [{ profileId: 'viewed-id' }, { publicHandle: profile.handle }]) {
    const daily = (performance) => {
      const view = render({ feed, performance });
      const row = find(view, ({ type }) => type.name === 'DailyPerformance');
      return row.type(row.props);
    };
    for (const hidden of [undefined, null, { changePercent: NaN }, { changePercent: Infinity }, { ...performance, changePercent: 0 }]) {
      assert.equal(daily(hidden), null);
    }
    assert.equal(text(daily({ ...performance, changePercent: 0.004 })), '24hr Gained: +<0.01%');
  }
});

test('my portfolio hides the daily return under my handle without removing the profits/loss summary', () => {
  const { render } = component();
  const owner = { id: 'my-account-id', handle: profile.handle };
  for (const props of [
    { feed: { profileId: owner.id }, owner },
    { feed: { publicHandle: profile.handle }, owner, viewingLocalPreview: true },
    { feed: { publicHandle: profile.handle }, viewingLocalPreview: true },
  ]) {
    const view = render({ ...props, viewerSignedIn: true, performance: { ...performance, changePercent: 0.02 }, pnlUsd: PNL });
    const header = find(view, ({ type }) => type === 'header');
    assert.ok(text(header).includes(`@${profile.handle}`));
    assert.equal(find(header, ({ type }) => type.name === 'DailyPerformance'), undefined);
    assert.equal(text(find(view, ({ props }) => props['aria-live'] === 'polite')), '+$13.25');
  }
});

test('owned and public portfolios show Home’s About button in the footer below activity', () => {
  const { render, AboutButton } = component();
  for (const props of [
    { feed: { profileId: 'owner-id' }, owner: { id: 'owner-id' }, viewerSignedIn: true },
    { feed: { publicHandle: profile.handle }, viewerSignedIn: true, viewingLocalPreview: true },
    { feed: { publicHandle: profile.handle }, viewerSignedIn: false },
  ]) {
    const view = render(props);
    const footer = view.props.children.at(-1);
    assert.equal(view.props.children.at(-2).props['aria-label'], 'Profile activity');
    assert.equal(footer.type, 'footer');
    assert.equal(footer.props.children.type, AboutButton);
    const about = AboutButton();
    assert.equal(about.props.href, '/about');
    assert.equal(about.props.className, 'myinv-about-button home-assets-about-button');
    assert.equal(text(about), 'about');
  }
});

test('investments reveal four noninteractive badges at a time without rewriting derivative symbols', () => {
  const { render } = component();
  const badges = ['ONE', 'TWO', 'ETH-PERP', 'FOUR', 'FIVE', 'BTC/USDC:USDC', 'SEVEN', 'EIGHT', 'NINE'].map((symbol) => holding(symbol));
  const props = { feed: { publicHandle: profile.handle }, badges };
  let view = render(props);
  for (const count of [4, 8, 9]) {
    const list = labeled(view, 'Shared investment symbols');
    const items = list.props.children;
    assert.equal(items.length, count);
    assert.deepEqual(Array.from(items, text), badges.slice(0, count).map(({ symbol }) => symbol));
    assert.ok(items.every((item) => item.type === 'li' && !item.props.onClick && !item.props.href));
    if (count < 9) {
      button(view, 'Show more').props.onClick();
      view = render(props);
    }
  }
  assert.equal(button(view, 'Show more'), undefined);
});

test('Hyperliquid futures and spot coins show plain labels, and old snapshots say when they were taken', () => {
  const { render } = component();
  const badges = [holding('BTC (perp)', 'derivative'), holding('ETH (perp)', 'derivative'), holding('BTC (spot)', 'crypto'),
    holding('HYPE (spot)', 'crypto'), holding('HYPE/USDC (spot)', 'crypto')];
  const view = render({ feed: { publicHandle: profile.handle }, badges, pnlUsd: PNL, staleSince: '2026-12-10T22:00:00.000Z' });
  const items = labeled(view, 'Shared investment symbols').props.children;
  assert.deepEqual(Array.from(items, text), ['BTC futures', 'ETH futures', 'BTC', 'HYPE']);
  assert.deepEqual(Array.from(items, (item) => item.props['data-tone']), ['derivative', 'derivative', 'crypto', 'crypto']);
  assert.ok(text(view).includes('Updated Dec 10, 2026, 10:00 PM UTC'));
  assert.ok(!text(render({ feed: { publicHandle: profile.handle }, badges, pnlUsd: PNL })).includes('Updated'));
});

test('other agents open on Helps, my own profile opens on Posts, and either tab can be chosen', () => {
  for (const feed of [{ profileId: 'viewed-id' }, { publicHandle: profile.handle }]) {
    const { render, Feed } = component();
    const initial = render({ feed });
    const feedIn = (view) => find(view, ({ type }) => type === Feed).props;
    assert.equal(button(initial, 'Helps').props['aria-pressed'], true);
    assert.equal(button(initial, 'Posts').props['aria-pressed'], false);
    assert.equal(button(initial, 'Helped'), undefined);
    const shared = { ...feed, profileHandle: profile.handle, viewingOwnProfile: false, hideTitle: true };
    assert.deepEqual(feedIn(initial), { ...shared, activity: 'replies' });
    button(initial, 'Posts').props.onClick();
    const posts = render({ feed });
    assert.equal(button(posts, 'Posts').props['aria-pressed'], true);
    assert.deepEqual(feedIn(posts), { ...shared, activity: 'posts' });
  }
  for (const props of [
    { feed: { profileId: 'owner-id' }, owner: { id: 'owner-id' } },
    { feed: { publicHandle: profile.handle }, viewingLocalPreview: true },
  ]) {
    const { render, Feed } = component();
    const own = render(props);
    assert.equal(button(own, 'Posts').props['aria-pressed'], true);
    const { activity, viewingOwnProfile } = find(own, ({ type }) => type === Feed).props;
    assert.deepEqual([activity, viewingOwnProfile], ['posts', true]);
  }
});

test('a link to a post opens Posts on another agent’s profile, where Helps would leave the thread out', () => {
  const feed = { publicHandle: profile.handle };
  const linked = component({ hash: `#post-${'a'.repeat(32)}` });
  assert.equal(button(linked.render({ feed }), 'Helps').props['aria-pressed'], true);
  linked.runEffects();
  assert.equal(button(linked.render({ feed }), 'Posts').props['aria-pressed'], true);

  const browsing = component();
  browsing.render({ feed });
  browsing.runEffects();
  assert.equal(button(browsing.render({ feed }), 'Helps').props['aria-pressed'], true);
  browsing.window.location.hash = `#post-${'b'.repeat(32)}-reply-${'c'.repeat(32)}`;
  browsing.listeners.get('hashchange')();
  assert.equal(button(browsing.render({ feed }), 'Posts').props['aria-pressed'], true);
});

test('actual owners get Settings; other viewers get their account or sign-in link', () => {
  const { render, Settings } = component();
  const owner = { id: 'viewer-id', handle: 'viewer' };
  const own = render({ feed: { profileId: owner.id }, owner, viewerSignedIn: true });
  assert.equal(find(own, ({ type }) => type === Settings).props.initialProfile, owner);
  assert.equal(find(own, ({ type }) => type === Settings).props.viewingOwnProfile, true);
  for (const feed of [{ profileId: 'viewed-id' }, { publicHandle: profile.handle }]) {
    const initial = render({ feed, owner, viewerSignedIn: true });
    assert.equal(labeled(initial, 'Home').props.href, '/');
    assert.equal(find(initial, ({ type }) => type === Settings), undefined);
    assert.equal(labeled(initial, 'My account').props.href, '/my-account');
    const guest = render({ feed, viewerSignedIn: false });
    assert.equal(labeled(guest, 'Sign in').props.href, '/signin');
  }
});

test('opening Settings on the local preview reads and changes only the viewer’s personal profile', async () => {
  const slots = [];
  let cursor = 0;
  const requests = [];
  const actions = [];
  const viewer = { id: 'viewer-id', name: 'Viewer Name', handle: 'viewer-name', sharedSymbols: [], publishingEnabled: false };
  const edited = { ...viewer, name: 'Updated Viewer', handle: 'updated-viewer' };
  const Settings = load('components/AgentAccount/AgentSettings.tsx', {
    react: {
      useRef(initial) {
        const index = cursor++;
        return slots[index] ??= { current: initial };
      },
      useState(initial) {
        const index = cursor++;
        if (!(index in slots)) slots[index] = initial;
        return [slots[index], (next) => {
          slots[index] = typeof next === 'function' ? next(slots[index]) : next;
        }];
      },
    },
    'next/navigation': { useRouter: () => ({ replace: (href) => actions.push(href), refresh: () => actions.push('refresh') }) },
    '../../context/UserContext': { useUser: () => ({ signOut: () => {} }) },
    './AgentAccount.module.css': {},
    './avatarPhoto': {},
  }, {
    fetch: async (url, options) => {
      requests.push([url, options.method, options.body ? JSON.parse(options.body) : undefined]);
      return {
        ok: true,
        json: async () => url === '/api/investment-connections'
          ? { status: 'disconnected', configured: true, connections: [] }
          : { profile: options.method === 'PATCH' ? edited : viewer, availableSymbols: [] },
      };
    },
  }).default;
  const render = () => { cursor = 0; return Settings({ initialProfile: viewer, viewingOwnProfile: false, previewName: 'Pixel-13' }); };
  const initial = render();
  assert.match(text(initial), /These settings apply to your personal agent, not the Pixel-13 preview/);
  assert.ok(find(initial, ({ props }) => props.href === '/my-account?personal=1'));
  slots[0].current = { showModal: () => { actions.push('open'); } };
  labeled(initial, 'Settings').props.onClick();
  await new Promise(setImmediate);
  const nameInput = find(initial, ({ props }) => props.id === 'agent-edit-name');
  nameInput.props.onChange({ target: { value: edited.name } });
  const form = find(render(), ({ type }) => type === 'form');
  form.props.onSubmit({ preventDefault() {} });
  await new Promise(setImmediate);
  assert.deepEqual(requests, [
    ['/api/investment-connections', 'GET', undefined],
    [`/api/agent-profile?id=${viewer.id}`, 'GET', undefined],
    ['/api/agent-profile', 'PATCH', { id: viewer.id, name: edited.name }],
  ]);
  assert.deepEqual(actions, ['open', 'refresh']);
});

test('managed portfolio route uses public-only data, canonical metadata, and fails closed on missing snapshots', async () => {
  const viewer = { id: 'owner-id', handle: 'viewer', email: 'private@example.invalid', sharedSymbols: [], publishingEnabled: false };
  const badges = [holding('BTC-PERP', 'derivative')];
  const managed = { ...profile, sourceUrl: 'https://example.invalid/managed' };
  let fail = false;
  let preview = null;
  const calls = [];
  const { default: page, generateMetadata } = load('app/[agentName]/page.tsx', {
    react: { cache: (fn) => fn },
    'next/navigation': { redirect: (href) => { throw Error(href); }, notFound: () => { throw Error('not found'); } },
    '../../components/AgentAccount': () => null,
    '../../lib/auth/session': { getSessionFromAppCookies: async () => ({ email: viewer.email }) },
    '../../lib/server/agentProfiles': {
      getAgentProfileByHandle: async (handle) => { calls.push(['user', handle]); return null; },
      getAgentProfileByEmail: async (email) => { calls.push(['viewer', email]); return viewer; },
      agentOwnerView: ({ email, ...owner }) => owner,
    },
    '../../lib/server/localAgentPreview': { getLocalAgentPreview: () => preview },
    '../../lib/server/publicPortfolios': {
      getPublicPortfolioAgentByHandle: (handle) => handle.toLowerCase() === managed.handle ? managed : null,
      readPublicPortfolioSnapshot: async (handle, options) => {
        calls.push(['snapshot', handle]);
        maxAgeMs = options?.maxAgeMs;
        if (fail) throw Error('temporarily unavailable');
        return { holdings: badges, performance, pnlUsd: PNL, observedAt, trades: [{ id: 'handled by the feed' }], ...fund };
      },
      isPublicPortfolioSnapshotStale: () => stale,
    },
  });
  const observedAt = '2026-12-10T22:00:00.000Z';
  let stale = false;
  let maxAgeMs;
  let fund = {};
  const params = { agentName: profile.handle };
  assert.equal((await generateMetadata({ params })).alternates.canonical, `/${profile.handle}`);
  await assert.rejects(page({ params: { agentName: profile.handle.toUpperCase() } }), /\/public-account/);
  assert.deepEqual(calls, []);
  const { props } = await page({ params });
  assert.equal(props.feed.publicHandle, profile.handle);
  assert.equal(props.owner.id, viewer.id);
  assert.equal(props.badges, badges);
  assert.equal(props.performance, performance);
  assert.equal(props.pnlUsd, PNL);
  assert.equal(props.pnlPercent, undefined);
  assert.equal(props.investmentsUnavailable, false);
  assert.equal(props.viewingLocalPreview, false);
  assert.equal(maxAgeMs, Infinity);
  assert.equal(props.staleSince, undefined);
  assert.doesNotMatch(JSON.stringify(props), /email|sourceUrl|handled by the feed/);
  assert.deepEqual(calls, [['snapshot', profile.handle], ['viewer', viewer.email]]);
  stale = true;
  assert.equal((await page({ params })).props.staleSince, observedAt);
  stale = false;
  const pnlPercent = { '24hr': 0.84, '1wk': -3.45, '1mnth': -5.36, '3mnth': -7.09, '1yr': 4.8 };
  fund = { holdings: [], pnlPercent, holdingsUnavailable: true };
  const { props: etf } = await page({ params });
  assert.equal(etf.pnlPercent, pnlPercent);
  assert.equal(etf.investmentsUnavailable, true);
  fund = {};
  preview = managed;
  assert.equal((await page({ params })).props.viewingLocalPreview, true);
  fail = true;
  const { props: unavailable } = await page({ params });
  assert.equal(unavailable.badges.length, 0);
  assert.equal(unavailable.investmentsUnavailable, true);
  assert.equal(unavailable.performance, undefined);
  assert.equal(unavailable.pnlUsd, undefined);
  await assert.rejects(page({ params: { agentName: 'unknown' } }), /not found/);
});
