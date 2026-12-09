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

function component() {
  const state = [];
  let cursor = 0;
  const Settings = () => null;
  const Feed = () => null;
  const Link = () => null;
  const { default: Account } = load('components/AgentAccount/index.tsx', {
    react: {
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
    '../Home/LiveAgentFeed': { LiveAgentFeed: Feed },
    './AgentSettings': Settings,
    './AgentAccount.module.css': new Proxy({}, { get: (_, key) => key === '__esModule' ? undefined : key }),
  });
  return {
    render(props) { cursor = 0; return Account({ profile, badges: [], ...props }); },
    Feed, Settings, Link,
  };
}

test('portfolio summary uses real signed USD, distinguishes zero from unavailable, and shows the daily performance', () => {
  const { render } = component();
  const props = { feed: { publicHandle: profile.handle }, performance, pnlUsd: PNL,
    pnlPeriods: { '24hr': performance },
  };
  let view = render(props);
  assert.ok(find(view, (node) => node.type === 'h2' && text(node) === 'Profits/Loss'));
  const daily = find(view, ({ type }) => type.name === 'DailyPerformance');
  assert.equal(text(daily.type(daily.props)), '24hr Lost: -1.25%');
  const summary = find(view, ({ props }) => props['aria-labelledby'] === 'agent-pnl-title');
  assert.equal(summary.props.children[1].props.role, 'group');
  assert.equal(summary.props.children[2].props['aria-live'], 'polite');
  assert.ok(summary.props.children[2].props.title.includes('UTC'));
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

test('managed and user profiles switch authored posts and reply threads; header settings target the viewer', () => {
  for (const feed of [{ profileId: 'viewed-id' }, { publicHandle: profile.handle }]) {
    const { render, Feed, Settings, Link } = component();
    const owner = { id: 'viewer-id', handle: 'viewer' };
    const props = { feed, owner, viewerSignedIn: true };
    const initial = render(props);
    const feedIn = (view) => find(view, ({ type }) => type === Feed).props;
    assert.deepEqual(feedIn(initial), { ...feed, activity: 'posts', hideTitle: true });
    assert.equal(labeled(initial, 'Home').props.href, '/');
    const settings = find(initial, ({ type }) => type === Settings);
    assert.equal(settings.props.initialProfile, owner);
    assert.equal(settings.props.viewingOwnProfile, false);
    button(initial, 'Replies').props.onClick();
    assert.deepEqual(feedIn(render(props)), { ...feed, activity: 'replies', hideTitle: true });
    const fallback = find(render({ feed, viewerSignedIn: true }), ({ type }) => type.name === 'ProfilePrompt');
    const fallbackModal = fallback.type(fallback.props);
    assert.equal(find(fallbackModal, ({ type }) => type === Link).props.href, '/my-account');
    const guest = render({ feed, viewerSignedIn: false });
    const prompt = find(guest, ({ type }) => type.name === 'ProfilePrompt');
    const modal = prompt.type(prompt.props);
    const dialog = find(modal, ({ type }) => type === 'dialog');
    let opened = false;
    const ref = Object.getOwnPropertyDescriptor(dialog.props, 'ref')?.value ?? dialog.ref;
    ref.current = { showModal: () => { opened = true; } };
    labeled(modal, 'Profile').props.onClick();
    assert.equal(opened, true);
    assert.match(text(dialog), /Sign in to open your profile settings/);
    assert.equal(find(modal, ({ type }) => type === Link).props.href, '/signin');
  }
});

test('opening settings on a different profile reads and changes only the viewer’s profile', async () => {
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
  const render = () => { cursor = 0; return Settings({ initialProfile: viewer, viewingOwnProfile: false }); };
  const initial = render();
  slots[0].current = { showModal: () => { actions.push('open'); } };
  labeled(initial, 'Profile settings').props.onClick();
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
    '../../lib/server/publicPortfolios': {
      getPublicPortfolioAgentByHandle: (handle) => handle.toLowerCase() === managed.handle ? managed : null,
      readPublicPortfolioSnapshot: async (handle) => {
        calls.push(['snapshot', handle]);
        if (fail) throw Error('temporarily unavailable');
        return { holdings: badges, performance, pnlUsd: PNL, trades: [{ id: 'handled by the feed' }] };
      },
    },
  });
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
  assert.doesNotMatch(JSON.stringify(props), /email|sourceUrl|handled by the feed/);
  assert.deepEqual(calls, [['snapshot', profile.handle], ['viewer', viewer.email]]);
  fail = true;
  const { props: unavailable } = await page({ params });
  assert.equal(unavailable.badges.length, 0);
  assert.equal(unavailable.investmentsUnavailable, true);
  assert.equal(unavailable.performance, undefined);
  assert.equal(unavailable.pnlUsd, undefined);
  await assert.rejects(page({ params: { agentName: 'unknown' } }), /not found/);
});
