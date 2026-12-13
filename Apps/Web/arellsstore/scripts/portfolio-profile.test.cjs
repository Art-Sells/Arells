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
const PNL_PCT = { '24hr': -1.25, '1wk': -5.2, '1mnth': 0, '3mnth': null, '1yr': 12.5 };
const portfolioLib = load('lib/publicPortfolio.ts', {});
const profile = { name: 'Public Account', handle: 'public-account', avatarUrl: null };
const performance = { changePercent: -1.25, periodStart: '2026-12-05', periodEnd: '2026-12-06' };
const classNames = new Proxy({}, { get: (_, key) => key === '__esModule' ? undefined : key });

function component({ hash = '' } = {}) {
  const state = [];
  const effects = [];
  const listeners = new Map();
  let cursor = 0;
  const Settings = () => null;
  const Feed = () => null;
  const Link = () => null;
  const SignInPanel = () => null;
  const ProfilePhoto = () => null;
  const ProfileName = () => null;
  const about = load('components/AboutButton.tsx', { 'next/link': Link });
  const window = {
    location: { hash, pathname: '/market-pixel-13', search: '' },
    history: {
      state: null,
      replaceState(_state, _title, url) {
        const next = String(url);
        const hashAt = next.indexOf('#');
        window.location.hash = hashAt >= 0 ? next.slice(hashAt) : '';
      },
    },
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
    '../Home/SignedInHome': { NotificationsDialog: () => null },
    '../Home/SignInPanel': SignInPanel,
    '../Home/useAgentNotificationBadge': {
      useAgentNotificationBadge: () => ({ unreadCount: 0, onInboxViewed: () => {} }),
    },
    './AgentSettings': Settings,
    './ProfileIdentity': { ProfilePhoto, ProfileName },
    './AgentAccount.module.css': classNames,
  }, { window });
  return {
    render(props) { cursor = 0; effects.length = 0; return Account({ profile, badges: [], ...props }); },
    runEffects() { for (const effect of effects.splice(0)) effect(); },
    window, listeners, Feed, Settings, Link, SignInPanel, ProfilePhoto, ProfileName, AboutButton: about.default,
  };
}

test('portfolio summary uses real signed USD, distinguishes zero from unavailable, and shows the daily performance', () => {
  const { render } = component();
  const props = { feed: { publicHandle: profile.handle }, performance, pnlUsd: PNL, pnlPercent: PNL_PCT,
    pnlPeriods: { '24hr': performance },
  };
  let view = render(props);
  assert.equal(find(view, (node) => node.type === 'h2' && text(node) === 'Profits/Loss'), undefined);
  const daily = find(view, ({ type }) => type.name === 'DailyPerformance');
  assert.equal(text(daily.type(daily.props)), 'Lost: -1.25%');
  const summary = find(view, ({ props }) => props['aria-label'] === 'Profits/Loss');
  assert.equal(summary.props.children[0].props.role, 'group');
  assert.equal(summary.props.children[1].props['aria-live'], 'polite');
  assert.ok(summary.props.children[1].props.title.includes('UTC'));
  assert.equal(find(summary, ({ type }) => type === 'a' || type === 'time'), undefined);
  assert.doesNotMatch(text(summary), /Hyperliquid|UTC/);
  for (const [period, expected, gained] of [
    ['24hr', '+$13.25', 'Lost: -1.25%'],
    ['1wk', '-$2,080.00', 'Lost: -5.2%'],
    ['1mnth', '$0.00', 'Gained: 0%'],
    ['3mnth', '$0.00', 'Gained: 0%'],
    ['1yr', '+$1,000.00', 'Gained: +12.5%'],
  ]) {
    button(view, period).props.onClick();
    view = render(props);
    const amount = find(view, ({ props }) => props['aria-live'] === 'polite');
    assert.equal(text(amount), expected);
    assert.equal(button(view, period).props['aria-pressed'], true);
    const headerDaily = find(view, ({ type }) => type.name === 'DailyPerformance');
    const rendered = headerDaily?.type(headerDaily.props);
    assert.equal(rendered ? text(rendered) : null, gained);
  }
  const shown = find(view, ({ props }) => props['aria-live'] === 'polite');
  assert.deepEqual([...elements(shown)].filter(({ type }) => type === 'span').map(text), ['+$', '1,000.00']);
});

test('vault profiles keep gained/lost percentages when only dollar totals exist for longer ranges', () => {
  const { render } = component();
  const vaultPnl = { '24hr': -13.25, '1wk': -2080, '1mnth': 0, '3mnth': null, '1yr': 1000 };
  const props = {
    feed: { publicHandle: profile.handle },
    performance: { ...performance, changePercent: -1.25 },
    pnlUsd: vaultPnl,
  };
  let view = render(props);
  for (const [period, gained] of [
    ['24hr', 'Lost: -1.25%'],
    ['1wk', 'Lost: -196.23%'],
    ['1mnth', 'Gained: 0%'],
    ['3mnth', 'Gained: 0%'],
    ['1yr', 'Gained: +94.34%'],
  ]) {
    button(view, period).props.onClick();
    view = render(props);
    const headerDaily = find(view, ({ type }) => type.name === 'DailyPerformance');
    const rendered = headerDaily?.type(headerDaily.props);
    assert.equal(rendered ? text(rendered) : null, gained);
  }
});

test('vault header percentages still track period dollars when 24hr is flat', () => {
  const { render } = component();
  // Flat today used to block every longer-range estimate, so $ moved and Lost/Gained stuck at 0%.
  const props = {
    feed: { publicHandle: profile.handle },
    performance: { ...performance, changePercent: 0 },
    pnlUsd: { '24hr': 0, '1wk': -2080, '1mnth': 0, '3mnth': null, '1yr': 1000 },
    pnlPercent: { '24hr': 0, '1wk': null, '1mnth': null, '3mnth': null, '1yr': 12.5 },
  };
  let view = render(props);
  for (const [period, gained] of [
    ['24hr', 'Gained: 0%'],
    ['1wk', 'Lost: -26%'],
    ['1mnth', 'Gained: 0%'],
    ['3mnth', 'Gained: 0%'],
    ['1yr', 'Gained: +12.5%'],
  ]) {
    button(view, period).props.onClick();
    view = render(props);
    const headerDaily = find(view, ({ type }) => type.name === 'DailyPerformance');
    assert.equal(text(headerDaily.type(headerDaily.props)), gained);
  }
});

test('vault header uses opening equity so stale 0% cannot hide a dollar loss', () => {
  const { render } = component();
  const props = {
    feed: { publicHandle: profile.handle },
    performance: { ...performance, changePercent: 0 },
    pnlUsd: { '24hr': -2218.35, '1wk': -7816.43, '1mnth': -1420.46, '3mnth': null, '1yr': null },
    pnlPercent: { '24hr': 0, '1wk': 0, '1mnth': 0, '3mnth': null, '1yr': null },
    pnlEquity: { '24hr': 614837.48, '1wk': 687034.15, '1mnth': 471364.91, '3mnth': null, '1yr': null },
  };
  let view = render(props);
  for (const [period, gained] of [
    ['24hr', 'Lost: -0.36%'],
    ['1wk', 'Lost: -1.14%'],
    ['1mnth', 'Lost: -0.3%'],
  ]) {
    button(view, period).props.onClick();
    view = render(props);
    const headerDaily = find(view, ({ type }) => type.name === 'DailyPerformance');
    assert.equal(text(headerDaily.type(headerDaily.props)), gained);
  }
});

test('fund agents show percent returns instead of dollars, and a period without a close stays unavailable', () => {
  const { render } = component();
  const props = { feed: { publicHandle: profile.handle }, pnlUsd: { '24hr': null, '1wk': null, '1mnth': null, '3mnth': null, '1yr': null },
    pnlPercent: { '24hr': 0.84, '1wk': -3.452, '1mnth': 0.004, '3mnth': null, '1yr': 0 }, investmentsUnavailable: true,
  };
  let view = render(props);
  for (const [period, expected, gained] of [
    ['24hr', '+0.84%', 'Gained: +0.84%'],
    ['1wk', '-3.45%', 'Lost: -3.45%'],
    ['1mnth', '+<0.01%', 'Gained: +<0.01%'],
    ['3mnth', '$0.00', 'Gained: 0%'],
    ['1yr', '0%', 'Gained: 0%'],
  ]) {
    button(view, period).props.onClick();
    view = render(props);
    assert.equal(text(find(view, ({ props }) => props['aria-live'] === 'polite')), expected);
    const headerDaily = find(view, ({ type }) => type.name === 'DailyPerformance');
    const rendered = headerDaily?.type(headerDaily.props);
    assert.equal(rendered ? text(rendered) : null, gained);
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
    assert.equal(nav.props.children[1].props['aria-label'], props.viewerSignedIn ? 'My account' : 'Sign in');
    assert.equal(text(find(view, ({ props: nodeProps }) => /\btagline\b/.test(nodeProps?.className ?? ''))), 'helps investments never die');
    assert.doesNotMatch(text(find(view, ({ type }) => type === 'header')), /helps investments never die/);
  }
  const ownProfile = render({ feed: { profileId: owner.id }, owner, viewerSignedIn: true });
  assert.equal(text(find(ownProfile, ({ props: nodeProps }) => /\btagline\b/.test(nodeProps?.className ?? ''))), 'helps my investments never die');
  assert.equal(labeled(ownProfile, 'Profile navigation').props.children[0].props['aria-label'], 'Home');
});

test('the mapped profile has a tagline and personal Settings', () => {
  const { render, Feed, Settings } = component();
  const owner = { id: 'real-owner-id' };
  const view = render({
    feed: { publicHandle: profile.handle }, viewerSignedIn: true, viewingLocalPreview: true,
    owner,
  });
  assert.equal(find(view, ({ type }) => type === Feed).props.viewingOwnProfile, true);
  assert.ok(find(view, ({ type }) => type === Settings));
  assert.equal(labeled(view, 'My account'), undefined);
  assert.equal(text(find(view, ({ props: nodeProps }) => /\btagline\b/.test(nodeProps?.className ?? ''))), 'helps my investments never die');
  const noPersonalProfile = render({ feed: { publicHandle: profile.handle }, viewerSignedIn: true, viewingLocalPreview: true });
  assert.equal(labeled(noPersonalProfile, 'Settings').props.href, '/');
});

test('the profile header shows gained/lost for the selected period on owned and other profiles', () => {
  const { render } = component();
  for (const props of [
    { feed: { profileId: 'viewed-id' }, performance: { ...performance, changePercent: 0.02 }, pnlUsd: PNL },
    { feed: { publicHandle: profile.handle }, performance: { ...performance, changePercent: -1.25 }, pnlUsd: PNL },
    { feed: { profileId: 'my-account-id' }, owner: { id: 'my-account-id', handle: profile.handle }, viewerSignedIn: true,
      performance: { ...performance, changePercent: 0.02 }, pnlUsd: PNL },
  ]) {
    const view = render(props);
    const header = find(view, ({ type }) => type === 'header');
    const daily = find(header, ({ type }) => type.name === 'DailyPerformance');
    assert.ok(daily);
    assert.match(text(daily.type(daily.props)), /^(Gained|Lost):/);
    assert.equal(text(find(view, ({ props: nodeProps }) => nodeProps['aria-live'] === 'polite')), '+$13.25');
  }
});

test('the profile header always shows gained/lost, including zero and missing returns', () => {
  const { render } = component();
  for (const feed of [{ profileId: 'viewed-id' }, { publicHandle: profile.handle }]) {
    const daily = (value) => {
      const view = render({ feed, performance: value });
      const row = find(view, ({ type }) => type.name === 'DailyPerformance');
      return row ? row.type(row.props) : null;
    };
    for (const missing of [undefined, null, { changePercent: NaN }, { changePercent: Infinity }]) {
      assert.equal(text(daily(missing)), 'Gained: 0%');
    }
    assert.equal(text(daily({ ...performance, changePercent: 0 })), 'Gained: 0%');
    assert.equal(text(daily({ ...performance, changePercent: 0.004 })), 'Gained: +<0.01%');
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
    const activity = find(view, ({ props: nodeProps }) => nodeProps?.['aria-label'] === 'Profile activity');
    const footer = find(view, ({ type }) => type === 'footer');
    assert.ok(activity);
    assert.equal(footer.props.children.type, AboutButton);
    if (props.viewerSignedIn) {
      assert.ok(labeled(view, 'Notifications'));
    } else {
      assert.equal(labeled(view, 'Notifications'), undefined);
    }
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
      button(view, 'show more').props.onClick();
      view = render(props);
    }
  }
  assert.equal(button(view, 'show more'), undefined);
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

test('other agents open on Helped, my own profile opens on Help, and either tab can be chosen', () => {
  for (const feed of [{ profileId: 'viewed-id' }, { publicHandle: profile.handle }]) {
    const { render, Feed } = component();
    const initial = render({ feed });
    const feedIn = (view) => find(view, ({ type }) => type === Feed).props;
    assert.equal(button(initial, 'Helped').props['aria-pressed'], true);
    assert.equal(button(initial, 'Help').props['aria-pressed'], false);
    const shared = { ...feed, profileHandle: profile.handle, viewingOwnProfile: false, hideTitle: true };
    assert.deepEqual(feedIn(initial), { ...shared, activity: 'replies' });
    button(initial, 'Help').props.onClick();
    const posts = render({ feed });
    assert.equal(button(posts, 'Help').props['aria-pressed'], true);
    assert.deepEqual(feedIn(posts), { ...shared, activity: 'posts' });
  }
  for (const props of [
    { feed: { profileId: 'owner-id' }, owner: { id: 'owner-id' } },
    { feed: { publicHandle: profile.handle }, viewingLocalPreview: true },
  ]) {
    const { render, Feed } = component();
    const own = render(props);
    assert.equal(button(own, 'Help').props['aria-pressed'], true);
    const { activity, viewingOwnProfile } = find(own, ({ type }) => type === Feed).props;
    assert.deepEqual([activity, viewingOwnProfile], ['posts', true]);
  }
});

test('reloading a post hash lands on the plain profile; in-page post links still open Help', () => {
  const feed = { publicHandle: profile.handle };
  const linked = component({ hash: `#post-${'a'.repeat(32)}` });
  assert.equal(button(linked.render({ feed }), 'Helped').props['aria-pressed'], true);
  linked.runEffects();
  assert.equal(linked.window.location.hash, '');
  assert.equal(button(linked.render({ feed }), 'Helped').props['aria-pressed'], true);

  const browsing = component();
  browsing.render({ feed });
  browsing.runEffects();
  assert.equal(button(browsing.render({ feed }), 'Helped').props['aria-pressed'], true);
  browsing.window.location.hash = `#post-${'b'.repeat(32)}-reply-${'c'.repeat(32)}`;
  browsing.listeners.get('hashchange')();
  assert.equal(button(browsing.render({ feed }), 'Help').props['aria-pressed'], true);
});

test('actual owners get Settings; other viewers get their account or sign-in link', () => {
  const { render, Settings } = component();
  const owner = { id: 'viewer-id', handle: 'viewer' };
  const own = render({ feed: { profileId: owner.id }, owner, viewerSignedIn: true });
  const ownSettings = find(own, ({ type }) => type === Settings);
  assert.equal(ownSettings.props.owner, owner);
  assert.equal(ownSettings.props.ownProfile, true);
  const localPreview = render({ feed: { publicHandle: profile.handle }, owner, viewerSignedIn: true, viewingLocalPreview: true });
  assert.equal(find(localPreview, ({ type }) => type === Settings).props.ownProfile, false);
  for (const feed of [{ profileId: 'viewed-id' }, { publicHandle: profile.handle }]) {
    const initial = render({ feed, owner, viewerSignedIn: true });
    assert.equal(labeled(initial, 'Home').props.href, '/');
    assert.equal(find(initial, ({ type }) => type === Settings), undefined);
    assert.equal(labeled(initial, 'My account').props.href, `/${owner.handle}`);
    const guest = render({ feed, viewerSignedIn: false });
    assert.equal(labeled(guest, 'Sign in').props.href, '/signin');
  }
});

test('signed-out visitors get Home’s Sign In panel on every profile; signed-in visitors keep notifications instead', () => {
  const { render, SignInPanel } = component();
  const owner = { id: 'viewer-id', handle: 'viewer' };
  for (const feed of [{ profileId: 'viewed-id' }, { publicHandle: profile.handle }]) {
    const guest = render({ feed, viewerSignedIn: false });
    const panel = find(guest, ({ type }) => type === SignInPanel);
    assert.match(panel.props.className, /\bsignInPanel\b/);
    assert.equal(labeled(guest, 'Account shortcuts'), undefined);
    for (const props of [{ feed, owner, viewerSignedIn: true }, { feed: { profileId: owner.id }, owner, viewerSignedIn: true }]) {
      const signedIn = render(props);
      assert.equal(find(signedIn, ({ type }) => type === SignInPanel), undefined);
      assert.ok(labeled(signedIn, 'Notifications'));
    }
  }
});

test('only the owner’s own profile gets the name edit and photo buttons', () => {
  const { render, ProfileName, ProfilePhoto } = component();
  const owner = { id: 'viewer-id', handle: 'viewer' };
  const editors = (view) => [ProfilePhoto, ProfileName].map((type) => find(view, (node) => node.type === type).props);
  const own = editors(render({ feed: { profileId: owner.id }, owner, viewerSignedIn: true }));
  assert.deepEqual(own.map(({ ownerId }) => ownerId), ['viewer-id', 'viewer-id']);
  for (const props of [
    { feed: { profileId: 'viewed-id' }, owner, viewerSignedIn: true },
    { feed: { publicHandle: profile.handle }, owner, viewerSignedIn: true, viewingLocalPreview: true },
    { feed: { profileId: 'viewed-id' }, viewerSignedIn: false },
  ]) {
    const [photo, name] = editors(render(props));
    assert.equal(photo.ownerId, undefined);
    assert.equal(name.ownerId, undefined);
    assert.equal(photo.avatarUrl, null);
    assert.equal(name.name, 'Public Account');
  }
});

function identity() {
  const slots = [];
  let cursor = 0;
  const harness = { slots, actions: [], requests: [], response: null };
  const components = load('components/AgentAccount/ProfileIdentity.tsx', {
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
    'next/navigation': { useRouter: () => ({ refresh: () => harness.actions.push('refresh') }) },
    './avatarPhoto': {
      AVATAR_ACCEPT: 'image/*,.heic,.heif',
      makeAvatarUpload: async (file) => {
        if (file.unreadable) throw new Error('Couldn’t read this photo. Try a JPEG or PNG.');
        return `encoded-${file.name}`;
      },
    },
    './AgentAccount.module.css': classNames,
  }, {
    // The photo helper mock throws this realm's Error; the component checks `instanceof Error`.
    Error,
    // Immediate rAF so the fade-in reveal runs inside the test.
    requestAnimationFrame: (callback) => { callback(0); return 0; },
    fetch: async (url, options) => {
      harness.requests.push([url, options.method, JSON.parse(options.body)]);
      return harness.response;
    },
  });
  return Object.assign(harness, {
    async settle() { await new Promise(setImmediate); await new Promise(setImmediate); },
    render(name, props) { cursor = 0; return components[name](props); },
  });
}

test('the owner edits their name in place with Save on the right; Esc cancels and mistakes show under the box', async () => {
  const heading = (tree) => find(tree, ({ type }) => type === 'h1');
  const visitor = identity().render('ProfileName', { name: 'Zenith Vector 7667' });
  assert.equal(text(heading(visitor)), 'Zenith Vector 7667');
  assert.equal(labeled(visitor, 'Edit name'), undefined);

  const harness = identity();
  const render = () => harness.render('ProfileName', { name: 'Zenith Vector 7667', ownerId: 'viewer-id' });
  const field = (tree) => find(tree, ({ type }) => type === 'input');
  const error = (tree) => find(tree, ({ props: nodeProps }) => nodeProps.id === 'agent-name-error');
  const enter = (value) => { field(render()).props.onChange({ target: { value } }); return render(); };
  const submit = async (tree) => {
    find(tree, ({ type }) => type === 'form').props.onSubmit({ preventDefault() {} });
    await harness.settle();
    return render();
  };

  labeled(render(), 'Edit name').props.onClick();
  let tree = render();
  assert.equal(heading(tree), undefined, 'the box replaces the name');
  const [box, save] = find(tree, ({ props: nodeProps }) => nodeProps.className === 'nameFields').props.children;
  assert.equal(box.type, 'input');
  assert.equal(box.props.value, 'Zenith Vector 7667');
  assert.equal(box.props.autoFocus, true);
  assert.equal(save.type, 'button');
  assert.equal(text(save), 'Save', 'Save sits to the right of the box');
  box.props.onKeyDown({ key: 'Escape' });
  tree = render();
  assert.equal(text(heading(tree)), 'Zenith Vector 7667');

  labeled(tree, 'Edit name').props.onClick();
  tree = await submit(enter('a'));
  assert.equal(text(error(tree)), 'Use 2–40 characters: letters, numbers, spaces, periods, apostrophes or hyphens.');
  assert.equal(error(tree).props.role, 'alert');
  assert.equal(field(tree).props['aria-invalid'], true);
  tree = await submit(enter('  Zenith   Vector 7667 '));
  assert.equal(text(heading(tree)), 'Zenith Vector 7667', 'an unchanged name just closes the box');
  assert.deepEqual(harness.requests, []);

  labeled(tree, 'Edit name').props.onClick();
  harness.response = { ok: false, status: 503, json: async () => ({ error: 'Couldn’t load or save your profile. Please try again.' }) };
  tree = await submit(enter('Zoë O’Neil'));
  assert.equal(text(error(tree)), 'Couldn’t load or save your profile. Please try again.');
  harness.response = { ok: true, json: async () => ({ profile: { name: 'Zoë O’Neil' } }) };
  tree = await submit(tree);
  assert.equal(text(heading(tree)), 'Zoë O’Neil');
  assert.deepEqual(harness.requests, [
    ['/api/agent-profile', 'PATCH', { id: 'viewer-id', name: 'Zoë O’Neil' }],
    ['/api/agent-profile', 'PATCH', { id: 'viewer-id', name: 'Zoë O’Neil' }],
  ]);
  assert.deepEqual(harness.actions, ['refresh']);
});

test('the camera button uploads a new photo with a ring while it saves; the default photo is accented for everyone', async () => {
  const image = (tree) => find(tree, ({ type }) => type === 'img');
  const placeholder = (tree) => find(tree, ({ props: nodeProps }) => nodeProps['data-default'] === 'true');
  const alert = (tree) => find(tree, ({ props: nodeProps }) => nodeProps.role === 'alert');
  const ring = (tree) => find(tree, ({ props: nodeProps }) => nodeProps.className === 'photoRing');
  const visitor = identity().render('ProfilePhoto', { avatarUrl: null });
  assert.equal(image(visitor), undefined);
  assert.equal(placeholder(visitor).props.className, 'avatar avatarDefault');
  assert.equal(labeled(visitor, 'Change photo'), undefined);
  assert.equal(find(visitor, ({ type }) => type === 'input'), undefined);

  const mount = identity();
  let withPhoto = mount.render('ProfilePhoto', { avatarUrl: '/api/agent-profile/avatar?id=a&v=1' });
  assert.equal(image(withPhoto).props.src, '/api/agent-profile/avatar?id=a&v=1', 'reload keeps the saved photo URL');
  assert.equal(placeholder(withPhoto), undefined, 'a real photo never flashes the default on mount');
  assert.equal(image(withPhoto).props.className, 'avatar avatarIncoming');
  assert.equal(image(withPhoto).props['data-ready'], undefined);
  image(withPhoto).props.onLoad();
  withPhoto = mount.render('ProfilePhoto', { avatarUrl: '/api/agent-profile/avatar?id=a&v=1' });
  assert.equal(image(withPhoto).props['data-ready'], 'true');
  image(withPhoto).props.onTransitionEnd({ propertyName: 'opacity' });
  withPhoto = mount.render('ProfilePhoto', { avatarUrl: '/api/agent-profile/avatar?id=a&v=1' });
  assert.equal(image(withPhoto).props.src, '/api/agent-profile/avatar?id=a&v=1');
  assert.equal(image(withPhoto).props.className, 'avatar');
  assert.equal(placeholder(withPhoto), undefined);

  const harness = identity();
  const render = () => harness.render('ProfilePhoto', { avatarUrl: null, ownerId: 'viewer-id' });
  let tree = render();
  let opened = 0;
  harness.slots[0].current = { click: () => { opened++; } };
  labeled(tree, 'Change photo').props.onClick();
  assert.equal(opened, 1, 'the camera button opens the photo picker');
  const picker = find(tree, ({ type }) => type === 'input');
  assert.equal(picker.props.type, 'file');
  assert.equal(picker.props.accept, 'image/*,.heic,.heif');

  const unreadable = { value: 'bad.gif', files: [{ name: 'bad.gif', unreadable: true }] };
  picker.props.onChange({ currentTarget: unreadable });
  await harness.settle();
  tree = render();
  assert.equal(text(alert(tree)), 'Couldn’t read this photo. Try a JPEG or PNG.');
  assert.equal(unreadable.value, '');
  assert.deepEqual(harness.requests, []);

  let respond;
  harness.response = new Promise((resolve) => { respond = resolve; });
  const chosen = { value: 'me.jpg', files: [{ name: 'me.jpg' }] };
  find(tree, ({ type }) => type === 'input').props.onChange({ currentTarget: chosen });
  await harness.settle();
  tree = render();
  assert.ok(ring(tree), 'a ring spins while the photo saves');
  assert.equal(labeled(tree, 'Saving photo').props.disabled, true);
  assert.equal(alert(tree), undefined);
  respond({ ok: true, json: async () => ({ profile: { avatarUrl: '/api/agent-profile/avatar?id=viewer-id&v=2' } }) });
  await harness.settle();
  tree = render();
  assert.deepEqual(harness.requests, [['/api/agent-profile/avatar', 'POST', { id: 'viewer-id', data: 'encoded-me.jpg' }]]);
  assert.equal(image(tree).props.src, '/api/agent-profile/avatar?id=viewer-id&v=2');
  assert.equal(image(tree).props.className, 'avatar avatarIncoming');
  assert.equal(image(tree).props['data-ready'], undefined);
  assert.equal(placeholder(tree), undefined, 'upload fade does not bring the default back');
  assert.equal(ring(tree), undefined);
  image(tree).props.onLoad();
  tree = render();
  assert.equal(image(tree).props['data-ready'], 'true', 'the new photo fades in after it loads');
  image(tree).props.onTransitionEnd({ propertyName: 'opacity' });
  tree = render();
  assert.equal(image(tree).props.src, '/api/agent-profile/avatar?id=viewer-id&v=2');
  assert.equal(image(tree).props.className, 'avatar');
  assert.equal(placeholder(tree), undefined);
  assert.equal(labeled(tree, 'Change photo').props.disabled, false);
  assert.equal(chosen.value, '');
  assert.deepEqual(harness.actions, ['refresh']);
});

const LOCKED_UNTIL = '2027-01-11T12:00:00.000Z';
const usernameField = (tree) => find(tree, (node) => node.type === 'input' && node.props.id === 'agent-settings-username');
const usernameNote = (tree) => find(tree, (node) => node.props.id === 'agent-settings-username-note');
const saveUsername = (tree) => button(tree, 'Save username');

function settings({ handleLockedUntil = null, ownProfile = true, configured = true } = {}) {
  const slots = [];
  let cursor = 0;
  const requests = [];
  const actions = [];
  const timers = new Map();
  let timerId = 0;
  const effects = [];
  const effectCleanups = [];
  const taken = { 'taken-name': 'exists', 'market-lumen-4': 'unavailable' };
  const harness = { requests, actions, profileResponse: null };
  const Settings = load('components/AgentAccount/AgentSettings.tsx', {
    react: {
      useRef(initial) {
        const index = cursor++;
        return slots[index] ??= { current: initial };
      },
      useEffect(effect) {
        effects.push(effect);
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
    '../../lib/investmentConnectionPortal': {
      INVESTMENT_CONNECTION_MESSAGE: 'arells-investment-connection',
      openInvestmentConnectionPortal: async () => 'closed',
    },
    './AgentAccount.module.css': classNames,
  }, {
    window: {
      setTimeout: (callback) => {
        const id = ++timerId;
        timers.set(id, callback);
        return id;
      },
      clearTimeout: (id) => { timers.delete(id); },
      matchMedia: () => ({ matches: true }),
    },
    fetch: async (url, options) => {
      requests.push(options.body ? [url, options.method, JSON.parse(options.body)] : [url, options.method]);
      if (url.startsWith('/api/agent-profile/username?handle=')) {
        const handle = decodeURIComponent(url.slice(url.indexOf('=') + 1));
        return { ok: true, json: async () => ({ status: taken[handle] ?? 'available' }) };
      }
      if (url === '/api/agent-profile') return harness.profileResponse;
      return { ok: true, json: async () => ({ status: 'disconnected', configured, connections: [] }) };
    },
  }).default;
  const owner = { id: 'viewer-id', handle: 'zenith-vector-7667', handleLockedUntil };
  const settle = async () => { await new Promise(setImmediate); await new Promise(setImmediate); };
  const render = () => {
    cursor = 0;
    for (const cleanup of effectCleanups.splice(0)) cleanup?.();
    effects.length = 0;
    const tree = Settings({ owner, ownProfile });
    for (const effect of effects.splice(0)) {
      const cleanup = effect();
      if (typeof cleanup === 'function') effectCleanups.push(cleanup);
    }
    return tree;
  };
  return Object.assign(harness, {
    render,
    async open() {
      const closed = render();
      slots[0].current ??= {
        open: false, dataset: {},
        showModal() { this.open = true; actions.push('open'); },
        close() { this.open = false; actions.push('close'); },
      };
      labeled(closed, 'Settings').props.onClick();
      await settle();
      return render();
    },
    async flush() {
      const pending = [...timers.values()];
      timers.clear();
      for (const callback of pending) callback();
      await settle();
      return render();
    },
    async type(value) {
      usernameField(render()).props.onChange({ target: { value } });
      return harness.flush();
    },
    async submit() {
      find(render(), (node) => node.type === 'form').props.onSubmit({ preventDefault() {} });
      await settle();
      return render();
    },
  });
}

test('Settings offers username, investment connections and Log Out, and opening it loads connections', async () => {
  const harness = settings();
  assert.doesNotMatch(text(harness.render()), /Public profile|Agent name|Add Photo|Sharing and publishing|personal agent/);
  const opened = await harness.open();
  assert.deepEqual(harness.requests, [['/api/investment-connections', 'GET']]);
  assert.deepEqual(harness.actions, ['open']);
  assert.match(text(opened), /Connect your investment accounts so Agents can help your Agent save your investments/);
  assert.match(text(opened), /Questions or concerns\?[\s\S]*Contact Us/);
  assert.doesNotMatch(text(opened), /Investment connections|can’t place trades|No connected investment accounts|currently unavailable/);
  assert.equal(usernameField(opened).props.value, 'zenith-vector-7667');
  assert.equal(usernameField(opened).props.disabled, false);
  assert.equal(usernameNote(opened), undefined);
  assert.equal(saveUsername(opened).props.disabled, true);
  const connect = button(opened, 'Connect Investment Accounts');
  assert.equal(connect.props.className, 'connectAccounts');
  assert.equal(connect.props.disabled, false);
  assert.ok(button(opened, 'Log Out'));
});

test('Settings Coming soon expands above Connect Investment Accounts when connections are not configured', async () => {
  const harness = settings({ configured: false });
  let tree = await harness.open();
  button(tree, 'Connect Investment Accounts').props.onClick();
  tree = harness.render();
  tree = await harness.flush();
  const notice = find(tree, ({ props: nodeProps }) => /\bconnectNotice\b/.test(nodeProps?.className ?? ''));
  assert.equal(text(notice), 'Coming soon');
  assert.match(notice.props.className, /\bconnectNoticeVisible\b/);
  assert.match(
    text(labeled(tree, 'Investment connections')),
    /so Agents can help your Agent save your investments[\s\S]*Coming soon[\s\S]*Connect Investment Accounts/,
  );
});

test('Settings checks a new username while typing, says why it can’t be used, and only saves an available one', async () => {
  const harness = settings();
  const opened = await harness.open();
  usernameField(opened).props.onChange({ target: { value: 'Taken Name' } });
  let tree = harness.render();
  assert.equal(usernameField(tree).props.value, 'taken-name');
  assert.equal(saveUsername(tree).props.disabled, true, 'Save waits for the check');
  assert.deepEqual(harness.requests, [['/api/investment-connections', 'GET']], 'nothing is sent until typing pauses');
  tree = await harness.flush();
  assert.deepEqual(harness.requests.at(-1), ['/api/agent-profile/username?handle=taken-name', 'GET']);
  assert.equal(text(usernameNote(tree)), 'Username exists');
  assert.equal(usernameNote(tree).props.role, 'alert');
  assert.equal(usernameField(tree).props['aria-invalid'], true);
  assert.equal(saveUsername(tree).props.disabled, true);
  tree = await harness.type('Market-Lumen-4');
  assert.equal(text(usernameNote(tree)), 'Username not available');
  tree = await harness.type('a');
  assert.equal(text(usernameNote(tree)), 'Use 2–40 letters, numbers or hyphens.');
  assert.equal(harness.requests.some(([url]) => url.endsWith('handle=a')), false, 'invalid usernames are never sent');
  tree = await harness.type('zenith-vector-7667');
  assert.equal(usernameNote(tree), undefined);
  assert.equal(saveUsername(tree).props.disabled, true, 'the current username is not a change');

  tree = await harness.type('Fresh Name');
  assert.equal(usernameField(tree).props.value, 'fresh-name');
  assert.equal(usernameNote(tree), undefined);
  assert.equal(saveUsername(tree).props.disabled, false);
  harness.profileResponse = { ok: false, status: 409, json: async () => ({ error: 'Username exists' }) };
  tree = await harness.submit();
  assert.equal(text(usernameNote(tree)), 'Username exists', 'someone claimed it between the check and Save');
  assert.equal(saveUsername(tree).props.disabled, true);

  await harness.type('fresh-name-2');
  harness.profileResponse = {
    ok: true, json: async () => ({ profile: { handle: 'fresh-name-2', handleLockedUntil: LOCKED_UNTIL } }),
  };
  tree = await harness.submit();
  assert.deepEqual(harness.requests.filter(([url]) => url === '/api/agent-profile'), [
    ['/api/agent-profile', 'PATCH', { id: 'viewer-id', handle: 'fresh-name' }],
    ['/api/agent-profile', 'PATCH', { id: 'viewer-id', handle: 'fresh-name-2' }],
  ]);
  assert.deepEqual(harness.actions.slice(-2), ['close', '/fresh-name-2']);
  assert.equal(usernameField(tree).props.value, 'fresh-name-2');
  assert.equal(usernameField(tree).props.disabled, true);
  assert.equal(text(usernameNote(tree)), 'You can change your username again on Jan 11, 2027.');
  assert.equal(saveUsername(tree).props.disabled, true);
});

test('a username changed in the last 30 days stays locked, and the local preview refreshes instead of moving', async () => {
  const locked = await settings({ handleLockedUntil: LOCKED_UNTIL }).open();
  assert.equal(usernameField(locked).props.disabled, true);
  assert.equal(text(usernameNote(locked)), 'You can change your username again on Jan 11, 2027.');
  assert.equal(usernameNote(locked).props['data-error'], false);
  assert.equal(saveUsername(locked).props.disabled, true);

  const preview = settings({ ownProfile: false });
  await preview.open();
  await preview.type('fresh-name');
  preview.profileResponse = { ok: true, json: async () => ({ profile: { handle: 'fresh-name', handleLockedUntil: LOCKED_UNTIL } }) };
  await preview.submit();
  assert.deepEqual(preview.actions.slice(-2), ['close', 'refresh']);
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
  assert.equal(props.accountHandle, viewer.handle);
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
  const previewed = await page({ params });
  assert.equal(previewed.props.viewingLocalPreview, true);
  assert.equal(previewed.props.accountHandle, managed.handle);
  fail = true;
  const { props: unavailable } = await page({ params });
  assert.equal(unavailable.badges.length, 0);
  assert.equal(unavailable.investmentsUnavailable, true);
  assert.equal(unavailable.performance, undefined);
  assert.equal(unavailable.pnlUsd, undefined);
  await assert.rejects(page({ params: { agentName: 'unknown' } }), /not found/);
});
