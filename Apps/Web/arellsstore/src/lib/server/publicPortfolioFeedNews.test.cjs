const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const ts = require('typescript');

const COINTELEGRAPH = 'https://cointelegraph.com/rss';
const THE_BLOCK = 'https://www.theblock.co/rss.xml';
const MARKETWATCH = 'https://feeds.content.dowjones.io/public/rss/mw_topstories';
const COIN_ARTICLE = 'https://cointelegraph.com/news/bitcoin-funds';
const BLOCK_ARTICLE = 'https://www.theblock.co/news/ecosystems/solana-update-123';
const NOW = Date.parse('2026-12-10T18:00:00Z');
const TODAY = 'Thu, 10 Dec 2026 12:00:00 +0000';

const filename = path.join(__dirname, 'publicPortfolioFeedNews.ts');
const { outputText } = ts.transpileModule(fs.readFileSync(filename, 'utf8'), {
  fileName: filename,
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 },
});
const init = new Function('exports', 'require', 'fetch', 'Date', outputText);

function setup(sources, time = { now: 0 }) {
  const calls = [];
  const exports = {};
  class Clock extends Date {
    static now() { return time.now; }
  }
  init(exports, require, async (url, options) => {
    calls.push({ url, options });
    const source = sources[url];
    return typeof source === 'function' ? source(options) : new Response(source ?? '<rss><channel/></rss>');
  }, Clock);
  return { ...exports, calls };
}

function item(title, url = COIN_ARTICLE, date = TODAY, description = '') {
  return `<item><title>${title}</title><link>${url}</link><pubDate>${date}</pubDate>${description}</item>`;
}
const rss = (...items) => `<?xml version="1.0" encoding="UTF-8"?><rss version="2.0"><channel>${items.join('')}</channel></rss>`;

test('requires a direct report of the exact asset move in the sampled window', async () => {
  const { getPublicFeedAssetMoves } = setup({
    [COINTELEGRAPH]: rss(
      item('Markets digest covers BTC as ETF outflows accelerate', COIN_ARTICLE, 'Thu, 10 Dec 2026 15:00:00 +0000'),
      item('Bitcoin Cash falls after ETF outflows', COIN_ARTICLE, 'Thu, 10 Dec 2026 14:00:00 +0000'),
      item('Bitcoin could rise after ETF inflows', COIN_ARTICLE, 'Thu, 10 Dec 2026 13:00:00 +0000'),
      item('Bitcoin fell yesterday after ETF outflows', COIN_ARTICLE, 'Thu, 10 Dec 2026 13:00:00 +0000'),
      item('Bitcoin gains market share after ETF inflows', COIN_ARTICLE, 'Thu, 10 Dec 2026 13:00:00 +0000'),
      item('Bitcoin sinks below $43K as investors pull $780M from ETFs', COIN_ARTICLE, 'Thu, 10 Dec 2026 11:00:00 +0000'),
      item('Bitcoin falls after ETF outflows'),
      item('Bitcoin rises after rate decision', COIN_ARTICLE, 'Thu, 10 Dec 2026 17:01:00 +0000'),
    ),
    [THE_BLOCK]: rss(
      item('Solana rises after network upgrade', BLOCK_ARTICLE),
      item('Ethereum rises as traders watch the markets', 'https://www.theblock.co/post/321/ethereum'),
      item('Ethereum falls after ETF outflows?', 'https://www.theblock.co/post/321/ethereum'),
      item('Ethereum drops support for legacy wallets after network upgrade', 'https://www.theblock.co/post/321/ethereum'),
    ),
    [MARKETWATCH]: rss(
      item('Why Nvidia shares fell 3% after earnings', 'https://www.marketwatch.com/story/nvidia-reports-earnings-a1b2c3d4'),
    ),
  });
  const reports = await getPublicFeedAssetMoves(['BTC', 'SOL', 'ETH', 'NVDA'], Date.parse('2026-12-10T10:00:00Z'),
    Date.parse('2026-12-10T17:00:00Z'), NOW);
  assert.deepEqual(reports.map(({ symbol, result, title }) => [symbol, result, title]), [
    ['BTC', 'loss', 'Bitcoin falls after ETF outflows'],
    ['SOL', 'gain', 'Solana rises after network upgrade'],
    ['ETH', 'gain', 'Ethereum rises as traders watch the markets'],
    ['NVDA', 'loss', 'Why Nvidia shares fell 3% after earnings'],
  ]);
  const futures = await getPublicFeedAssetMoves(['BTC (perp)'], Date.parse('2026-12-10T10:00:00Z'),
    Date.parse('2026-12-10T17:00:00Z'), NOW, 'loss');
  assert.deepEqual(futures.map(({ symbol, result, title }) => [symbol, result, title]), [
    ['BTC (perp)', 'loss', 'Bitcoin falls after ETF outflows'],
  ]);
  const losses = await getPublicFeedAssetMoves(['BTC', 'SOL', 'ETH', 'NVDA'], Date.parse('2026-12-10T10:00:00Z'),
    Date.parse('2026-12-10T17:00:00Z'), NOW, 'loss');
  assert.deepEqual(losses.map(({ symbol, result, title }) => [symbol, result, title]), [
    ['BTC', 'loss', 'Bitcoin falls after ETF outflows'],
    ['NVDA', 'loss', 'Why Nvidia shares fell 3% after earnings'],
  ]);
});

test('looks back to earlier Google News days when the requested window is empty', async () => {
  const google = (query) =>
    `https://news.google.com/rss/search?q=${encodeURIComponent(query)}&hl=en-US&gl=US&ceid=US:en`;
  const article = 'https://news.google.com/rss/articles/CBMiHyperliquidFalls';
  const { getPublicFeedAssetMoves, calls } = setup({
    [google('Hyperliquid after:2026-12-10 before:2026-12-11')]: rss(),
    [google('Hyperliquid after:2026-11-26 before:2026-12-10')]: rss(
      `<item><title>Hyperliquid falls after liquidations - Reuters</title><link>${article}?oc=5</link><pubDate>Wed, 09 Dec 2026 12:00:00 +0000</pubDate><source url="https://www.reuters.com">Reuters</source></item>`,
    ),
  });
  const reports = await getPublicFeedAssetMoves(['HYPE'], Date.parse('2026-12-10T00:00:00Z'),
    Date.parse('2026-12-10T17:00:00Z'), NOW);
  assert.deepEqual(reports.map(({ symbol, result, title, publisher }) => [symbol, result, title, publisher]), [
    ['HYPE', 'loss', 'Hyperliquid falls after liquidations', 'Reuters'],
  ]);
  assert.ok(calls.some(({ url }) => url.includes(encodeURIComponent('Hyperliquid after:2026-12-10 before:2026-12-11'))));
  assert.ok(calls.some(({ url }) => url.includes(encodeURIComponent('Hyperliquid after:2026-11-26 before:2026-12-10'))));
});

test('date-searches Google News for a trade-day move and keeps the publisher in the citation', async () => {
  const after = '2026-12-10';
  const before = '2026-12-11';
  const google = (query) =>
    `https://news.google.com/rss/search?q=${encodeURIComponent(query)}&hl=en-US&gl=US&ceid=US:en`;
  const article = 'https://news.google.com/rss/articles/CBMiXEnergyFalls';
  const { getPublicFeedAssetMoves, copyPublicFeedNews } = setup({
    [google('X-Energy after:2026-12-10 before:2026-12-11')]: rss(
      `<item><title>X-Energy falls after contract delay - Reuters</title><link>${article}?oc=5</link><pubDate>${TODAY}</pubDate><source url="https://www.reuters.com">Reuters</source></item>`,
    ),
  });
  const reports = await getPublicFeedAssetMoves(['XE'], Date.parse('2026-12-10T00:00:00Z'),
    Date.parse('2026-12-10T17:00:00Z'), NOW);
  assert.deepEqual(reports.map(({ symbol, result, title, publisher, url }) => [symbol, result, title, publisher, url]), [
    ['XE', 'loss', 'X-Energy falls after contract delay', 'Reuters', article],
  ]);
  assert.deepEqual(copyPublicFeedNews(reports[0]), {
    symbol: 'XE', title: 'X-Energy falls after contract delay', publisher: 'Reuters',
    url: article, publishedAt: '2026-12-10T12:00:00.000Z',
  });
});

test('picks the newest attributed story for a requested asset across both publisher formats', async () => {
  const { getPublicFeedNews, calls } = setup({
    [COINTELEGRAPH]: rss(
      item('Bitcoin funds &amp; market flows', `${COIN_ARTICLE}?utm_source=rss&amp;tracking=discard#fragment`,
        TODAY, '<description>Private payload is not part of public metadata.</description>'),
      item('BCH outlook', 'https://cointelegraph.com/news/bitcoin-cash', 'Thu, 10 Dec 2026 16:00:00 +0000'),
    ),
    [THE_BLOCK]: rss(item('<![CDATA[Solana rolls out a new release]]>', BLOCK_ARTICLE, 'Thu, 10 Dec 2026 15:00:00 +0000')),
  });
  assert.deepEqual(await getPublicFeedNews([' btc ', 'sol', 'SOL'], NOW), {
    symbol: 'SOL', title: 'Solana rolls out a new release', publisher: 'The Block',
    url: BLOCK_ARTICLE, publishedAt: '2026-12-10T15:00:00.000Z',
  });
  assert.deepEqual(await getPublicFeedNews(['BTC'], NOW), {
    symbol: 'BTC', title: 'Bitcoin funds & market flows', publisher: 'Cointelegraph',
    url: COIN_ARTICLE, publishedAt: '2026-12-10T12:00:00.000Z',
  });
  assert.deepEqual(calls.map(({ url }) => url), [COINTELEGRAPH, THE_BLOCK]);
  for (const { options } of calls) {
    assert.equal(options.redirect, 'error');
    assert.equal(options.cache, 'no-store');
    assert.equal(options.credentials, 'omit');
    assert.ok(options.signal instanceof AbortSignal);
  }
});

test('evaluates publication instants in UTC on each call, including with a warm cache', async () => {
  const { getPublicFeedNews, calls } = setup({
    [COINTELEGRAPH]: rss(
      item('Bitcoin UTC midnight', COIN_ARTICLE, 'Wed, 09 Dec 2026 19:00:00 -0500'),
      item('Bitcoin prior UTC day', COIN_ARTICLE, 'Thu, 10 Dec 2026 06:59:59 +0700'),
      item('Bitcoin future today', COIN_ARTICLE, 'Thu, 10 Dec 2026 13:01:00 -0500'),
      item('Bitcoin tomorrow', COIN_ARTICLE, '2026-12-11T00:01:00Z'),
      item('Bitcoin ambiguous calendar date', COIN_ARTICLE, '2026-12-10'),
      item('Bitcoin invalid clock', COIN_ARTICLE, 'Thu, 10 Dec 2026 24:00:00 +0000'),
    ),
  });
  for (const [time, expected] of [
    ['2026-12-10T00:00:00Z', 'Bitcoin UTC midnight'],
    ['2026-12-10T18:00:00Z', 'Bitcoin UTC midnight'],
    ['2026-12-10T18:01:00Z', 'Bitcoin future today'],
    ['2026-12-11T00:00:00Z', undefined],
    ['2026-12-11T00:01:00Z', 'Bitcoin tomorrow'],
  ]) {
    assert.equal((await getPublicFeedNews(['BTC'], Date.parse(time)))?.title, expected);
  }
  assert.equal(calls.length, 2);
});

test('shares only canonical publisher links for stock-specific news', async () => {
  const article = 'https://www.marketwatch.com/story/nvidia-reports-earnings-a1b2c3d4';
  const { getPublicFeedNews, calls } = setup({
    [MARKETWATCH]: rss(item('Nvidia reports earnings', `${article}?mod=rss`), item('Generic market update', article)),
  });
  assert.equal(await getPublicFeedNews(['ETH'], NOW), undefined);
  assert.ok(calls.every(({ url }) => url !== MARKETWATCH));
  assert.deepEqual(await getPublicFeedNews(['NVDA'], NOW), {
    symbol: 'NVDA', title: 'Nvidia reports earnings', publisher: 'MarketWatch',
    url: article, publishedAt: '2026-12-10T12:00:00.000Z',
  });
});

test('rejects substrings, generic aliases, and a different asset with a related name', async () => {
  const { getPublicFeedNews } = setup({
    [COINTELEGRAPH]: rss(
      item('wBTC v2 adds support for XBTC and BitcoinCash'),
      item('Bitcoin Cash and Wrapped Bitcoin adoption'),
      item('Ethereum Classic investors follow Wrapped Ether'),
      item('Ripple expands payment partnerships'),
      item('Stellar performance and a LINK in the chain'),
      item('The SEC responds to AI reporting'),
      item('A chart for $AI.B and $AIS'),
    ),
  });
  assert.equal(await getPublicFeedNews(['BTC', 'ETH', 'XRP', 'XLM', 'LINK', 'AI'], NOW), undefined);
  assert.equal((await getPublicFeedNews(['BCH'], NOW))?.title, 'Bitcoin Cash and Wrapped Bitcoin adoption');
});

test('accepts an unfamiliar ticker only when explicitly identified and skips unusable inputs', async () => {
  const { getPublicFeedNews, calls } = setup({
    [COINTELEGRAPH]: rss(item('Markets digest covers $RNDM and more')),
  });
  assert.equal(await getPublicFeedNews(['{{BTC}}', '', 'ETH/USD', 'ſ'], NOW), undefined);
  assert.equal(await getPublicFeedNews(['BTC'], NaN), undefined);
  assert.equal(calls.length, 0);
  assert.equal((await getPublicFeedNews(['rndm'], NOW))?.symbol, 'RNDM');
});

test('revalidates persisted citations and copies only normalized public metadata', () => {
  const { copyPublicFeedNews } = setup({});
  const record = {
    symbol: ' btc ', title: '  Bitcoin\tfunds update ', publisher: 'Cointelegraph',
    url: `${COIN_ARTICLE}?utm_medium=rss#news`, publishedAt: '2025-11-30T06:00:00-05:00',
    irrelevant: 'not copied',
  };
  assert.deepEqual(copyPublicFeedNews(record), {
    symbol: 'BTC', title: 'Bitcoin funds update', publisher: 'Cointelegraph',
    url: COIN_ARTICLE, publishedAt: '2025-11-30T11:00:00.000Z',
  });
  for (const url of [
    'http://cointelegraph.com/news/bitcoin-funds',
    'https://cointelegraph.com.evil.example/news/bitcoin-funds',
    'https://cointelegraph.com@evil.example/news/bitcoin-funds',
    'https://token@cointelegraph.com/news/bitcoin-funds',
    'https://cointelegraph.com:8443/news/bitcoin-funds',
    'https://127.0.0.1/news/bitcoin-funds',
    'https://cointelegraph.com/redirect?url=https://evil.example/',
    'https://cointelegraph.com/news/%2e%2e/news/bitcoin-funds',
    'https://cointelegraph.com/news/bitcoin%2Ffunds',
    BLOCK_ARTICLE,
  ]) {
    assert.equal(copyPublicFeedNews({ ...record, url }), null, url);
  }
  for (const changes of [
    { publisher: 'Bitcoin News' },
    { publisher: 'The Block' },
    { title: 'Ethereum update' },
    { title: '<em>Bitcoin</em> update' },
    { title: 'Bitcoin {{return}}' },
    { title: 'Bitcoin update\u202E' },
    { title: `Bitcoin ${'x'.repeat(240)}` },
    { publishedAt: '2025-02-30T12:00:00Z' },
    { publishedAt: '2025-11-30' },
  ]) {
    assert.equal(copyPublicFeedNews({ ...record, ...changes }), null, JSON.stringify(changes));
  }
  assert.equal(copyPublicFeedNews(null), null);
});

test('drops entries with unsafe metadata or duplicate fields without discarding valid neighboring items', async () => {
  const { getPublicFeedNews } = setup({
    [COINTELEGRAPH]: rss(
      item('Bitcoin false source', 'https://cointelegraph.com.evil.example/news/bitcoin-funds'),
      item('Bitcoin <em>nested markup</em>'),
      item('Bitcoin escaped &lt;script&gt;'),
      item('Bitcoin two links', COIN_ARTICLE, TODAY, `<link>${COIN_ARTICLE}</link>`),
      item('Bitcoin {{news}}'),
      item('Bitcoin impossible date', COIN_ARTICLE, 'Tue, 31 Nov 2026 12:00:00 +0000'),
      item('Bitcoin verified metadata'),
    ),
  });
  assert.equal((await getPublicFeedNews(['BTC'], NOW))?.title, 'Bitcoin verified metadata');
});

test('fails open on malformed, oversized, or unavailable feeds', async () => {
  const oversized = () => new Response(new Uint8Array(1_048_577));
  const { getPublicFeedNews, calls } = setup({
    [COINTELEGRAPH]: oversized,
    [THE_BLOCK]: () => Response.redirect('https://redirect.example/rss'),
  });
  assert.equal(await getPublicFeedNews(['BTC'], NOW), undefined);
  assert.equal(await getPublicFeedNews(['BTC'], NOW), undefined);
  assert.equal(calls.length, 2);
  for (const xml of [
    `<html><channel>${item('Bitcoin HTML')}</channel></html>`,
    `${rss(item('Bitcoin before malformed close'))}<rss>`,
    `<!DOCTYPE rss [<!ENTITY bitcoin "Bitcoin">]>${rss(item('&bitcoin; update'))}`,
  ]) {
    const { getPublicFeedNews } = setup({
      [COINTELEGRAPH]: xml,
      [THE_BLOCK]: () => { throw new Error('network unavailable'); },
    });
    assert.equal(await getPublicFeedNews(['BTC'], NOW), undefined);
  }
});

test('times out a publisher that never responds and keeps the healthy result', async () => {
  const { getPublicFeedNews, calls } = setup({
    [COINTELEGRAPH]: () => new Promise(() => {}),
    [THE_BLOCK]: rss(item('Bitcoin markets digest', 'https://www.theblock.co/post/123/bitcoin-markets')),
  });
  const start = performance.now();
  const headline = await getPublicFeedNews(['BTC'], NOW);
  assert.equal(headline?.publisher, 'The Block');
  assert.ok(performance.now() - start < 3_000);
  assert.equal(calls[0].options.signal.aborted, true);
  assert.equal(calls[1].options.signal.aborted, false);
  assert.deepEqual(await getPublicFeedNews(['BTC'], NOW), headline);
  assert.equal(calls.length, 2);
});

test('shares in-flight requests and retries failing sources sooner than successful ones', async () => {
  const time = { now: 10_000 };
  let release;
  const ready = new Promise((resolve) => { release = resolve; });
  const { getPublicFeedNews, calls } = setup({
    [COINTELEGRAPH]: () => ready.then(() => new Response(rss(item('Bitcoin market update')))),
    [THE_BLOCK]: () => new Response(null, { status: 503 }),
  }, time);
  const first = getPublicFeedNews(['BTC'], NOW);
  const second = getPublicFeedNews(['ETH'], NOW);
  assert.equal(calls.length, 2);
  release();
  const news = await first;
  assert.equal(news.title, 'Bitcoin market update');
  assert.equal(await second, undefined);
  news.title = 'Not the cached headline';
  time.now += 60_001;
  assert.equal((await getPublicFeedNews(['BTC'], NOW))?.title, 'Bitcoin market update');
  assert.deepEqual(calls.map(({ url }) => url), [COINTELEGRAPH, THE_BLOCK, THE_BLOCK]);
  time.now += 240_001;
  await getPublicFeedNews(['BTC'], NOW);
  assert.deepEqual(calls.map(({ url }) => url), [COINTELEGRAPH, THE_BLOCK, THE_BLOCK, COINTELEGRAPH, THE_BLOCK]);
});

test('strips RSS publisher taglines and leading Video prefixes from Google News items', async () => {
  const google = (query) =>
    `https://news.google.com/rss/search?q=${encodeURIComponent(query)}&hl=en-US&gl=US&ceid=US:en`;
  const article = 'https://news.google.com/rss/articles/CBMiAbcBitcoinVideo';
  const { getPublicFeedAssetMoves } = setup({
    [COINTELEGRAPH]: rss(),
    [THE_BLOCK]: rss(),
    [MARKETWATCH]: rss(),
    [google('Bitcoin after:2026-12-10 before:2026-12-11')]: rss(
      `<item><title>Video Bitcoin falls to multi-year lows as crypto markets tumble - ABC News</title><link>${article}</link><pubDate>${TODAY}</pubDate><source url="https://abcnews.go.com">ABC News - Breaking News, Latest News and Videos</source></item>`,
    ),
  });
  const [news] = await getPublicFeedAssetMoves(['BTC'], Date.parse('2026-12-10T00:00:00Z'),
    Date.parse('2026-12-10T17:00:00Z'), NOW);
  assert.equal(news?.publisher, 'ABC News');
  assert.equal(news?.title, 'Bitcoin falls to multi-year lows as crypto markets tumble');
});
