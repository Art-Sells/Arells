import { SaxesParser } from 'saxes';
import type { FeedNews } from '../agentFeed';

const SOURCES = [
  {
    publisher: 'Cointelegraph',
    feedUrl: 'https://cointelegraph.com/rss',
    hosts: ['cointelegraph.com', 'www.cointelegraph.com'],
    articlePath: /^\/(?:news|magazine)\/[a-z0-9-]+\/?$/,
  },
  {
    publisher: 'The Block',
    feedUrl: 'https://www.theblock.co/rss.xml',
    hosts: ['theblock.co', 'www.theblock.co'],
    articlePath: /^\/(?:news\/[a-z0-9-]+\/[a-z0-9-]+|post\/\d+(?:\/[a-z0-9-]+)?)\/?$/,
  },
  {
    publisher: 'MarketWatch',
    feedUrl: 'https://feeds.content.dowjones.io/public/rss/mw_topstories',
    hosts: ['marketwatch.com', 'www.marketwatch.com'],
    articlePath: /^\/story\/[a-z0-9-]+-[a-f0-9]{8}\/?$/,
  },
] as const;
type Source = typeof SOURCES[number];

const DAY_MS = 86_400_000;
const TIMEOUT_MS = 1_400;
const CACHE_MS = 5 * 60_000;
const RETRY_MS = 60_000;
const MAX_FEED_BYTES = 1_048_576;
const MAX_ITEMS = 100;
const MAX_TITLE = 240;
const MAX_URL = 512;
const TICKER = /^[A-Za-z][A-Za-z0-9]{0,9}(?:[.-][A-Za-z0-9]{1,5})?$/;

const word = (pattern: string, flags = 'iu') =>
  new RegExp(`(?<![\\p{L}\\p{N}_])(?:${pattern})(?![\\p{L}\\p{N}_])`, flags);

// Match distinctive names whole. Shared words (e.g. Ripple, Polygon, and
// Stellar) alone aren't enough to establish that a headline is about the asset.
const NAMES = new Map<string, RegExp>([
  ['BTC', word('(?<!Wrapped )Bitcoin(?![ -](?:Cash|SV|Gold|Diamond|ABC)\\b|\\.com\\b)')],
  ['ETH', word('(?<!Wrapped )Ethereum(?! Classic\\b)|(?<!Wrapped )Ether')],
  ['BCH', word('Bitcoin[ -]Cash')],
  ['BSV', word('Bitcoin[ -]SV')],
  ['ETC', word('Ethereum Classic')],
  ['SOL', word('Solana')],
  ['BNB', word('BNB Chain|Binance Coin')],
  ['DOGE', word('Dogecoin')],
  ['ADA', word('Cardano')],
  ['LINK', word('Chainlink')],
  ['TRX', word('Tron Network|Tron blockchain')],
  ['XLM', word('Stellar Network|Stellar Lumens')],
  ['LTC', word('Litecoin')],
  ['XMR', word('Monero')],
  ['ZEC', word('Zcash')],
  ['AVAX', word('Avalanche Network|Avalanche blockchain')],
  ['DOT', word('Polkadot')],
  ['TON', word('Toncoin')],
  ['ATOM', word('Cosmos Hub')],
  ['SHIB', word('Shiba Inu')],
  ['USDC', word('USD Coin')],
  ['USDT', word('Tether')],
  ['HYPE', word('Hyperliquid')],
  ['STRK', word('Starknet')],
  ['ENA', word('Ethena')],
  ['NVDA', word('Nvidia')],
  ['AAPL', word('Apple (?:Inc|shares|stock|earnings)|iPhone maker')],
  ['MSFT', word('Microsoft')],
  ['AMZN', word('Amazon(?:[’\']s)? (?:shares|stock|earnings)|Amazon\\.com')],
  ['GOOGL', word('Alphabet(?:[’\']s)? (?:shares|stock|earnings)|Google parent')],
  ['GME', word('GameStop')],
  ['TSLA', word('Tesla')],
  ['COIN', word('Coinbase')],
  ['MSTR', word('MicroStrategy')],
  ['HOOD', word('Robinhood')],
]);
const PLAIN_TICKERS = new Set(
  'BTC ETH BCH BSV SOL XRP BNB ADA TRX XLM LTC XMR ZEC AVAX SHIB USDC USDT NVDA TSLA MSTR AAPL MSFT AMZN GOOGL GME'.split(' '),
);
const STOCKS = new Set('NVDA TSLA MSTR AAPL MSFT AMZN GOOG GOOGL GME COIN HOOD'.split(' '));

function ticker(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const symbol = value.trim();
  return TICKER.test(symbol) ? symbol.toUpperCase() : null;
}

function matchTicker(symbol: string): (title: string) => boolean {
  const escaped = symbol.replace(/\./g, '\\.');
  // An unfamiliar or ambiguous ticker needs an explicit cashtag.
  const cashtag = word(`\\$${escaped}(?![.-][A-Z0-9])`, 'iu');
  const plain = PLAIN_TICKERS.has(symbol) ? word(`${escaped}(?![.-][A-Z0-9])`, 'u') : undefined;
  const name = NAMES.get(symbol);
  return (title) => cashtag.test(title) || Boolean(plain?.test(title) || name?.test(title));
}

export function mentionsMarketAsset(text: string): boolean {
  return [...NAMES.values()].some((name) => name.test(text));
}

// Do not infer price direction from a portfolio or a fill. Require an attributed, direct
// price report about this exact asset and a specific event in the same headline.
const MOVE_HEAD = /^(?:[’']s)?\s+(?:(?:stock|shares|price|token)\s+)?(?:(?:is|are)\s+)?(up|down|rose|rises?|rising|jump(?:s|ed)?|climb(?:s|ed)?|surge(?:s|d)?|rall(?:y|ies|ied)|gain(?:s|ed)?|fell|falls?|falling|drop(?:s|ped)?|slip(?:s|ped)?|decline(?:s|d)?|sink(?:s)?|sank|tumble(?:s|d)?|plunge(?:s|d)?|slide(?:s)?|slid)\b/i;
const DOWN = /^(?:down|fell|fall|drop|slip|declin|sink|sank|tumbl|plung|slid)/i;
const PRICE_TAIL = /^(?:(?:(?:by|about|over|nearly|more than|less than|almost)\s+)?\d+(?:\.\d+)?%|sharply|slightly|modestly)?(?:\s*(?:to|past|above|below|under|over)\s+\$[\d,.]+(?:[km])?)?$/i;
const CATALYST = /\b(?:earnings|results|guidance|forecast|outlook|revenue|sales|rate (?:decision|cut|hike)|inflation (?:report|data)|(?:etf|fund) (?:approval|launch|flows?|inflows?|outflows?)|(?:regulatory|sec) (?:approval|action|decision|filing)|ruling|lawsuit|settlement|upgrade|downgrade|network (?:outage|upgrade|launch)|hack|exploit|liquidations?|token unlock|buyback|stock split|listing|delisting|acquisition|merger|partnership|ban|tariffs?)\b/i;
const RETROSPECTIVE = /\b(?:last (?:week|month|year)|(?:days?|weeks?|months?|years?) ago|previous (?:week|month|year)|yesterday)\b/i;

function reportedMove(symbol: string, title: string): 'gain' | 'loss' | undefined {
  if (title.includes('?') || RETROSPECTIVE.test(title)) return;
  const subject = title.replace(/^why\s+/i, '');
  const escaped = symbol.replace(/\./g, '\\.');
  const matches = [
    NAMES.get(symbol)?.exec(subject),
    word(`\\$${escaped}(?![.-][A-Z0-9])`, 'iu').exec(subject),
    PLAIN_TICKERS.has(symbol) ? word(`${escaped}(?![.-][A-Z0-9])`, 'u').exec(subject) : null,
  ];
  for (const match of matches) {
    if (match?.index !== 0) continue;
    const predicate = subject.slice(match[0].length);
    const move = MOVE_HEAD.exec(predicate);
    if (!move) continue;
    const tail = predicate.slice(move[0].length);
    const event = /\b(?:after|amid|as|following|on)\s+(.+)/i.exec(tail);
    // “Gains market share” and “drops support” are not reported price moves.
    if (event && PRICE_TAIL.test(tail.slice(0, event.index).trim().replace(/,$/, '').trim()) && CATALYST.test(event[1])) {
      return DOWN.test(move[1]) ? 'loss' : 'gain';
    }
  }
}

function safeTitle(value: unknown): string | null {
  if (typeof value !== 'string' || value.length > MAX_TITLE * 2) return null;
  const title = value.replace(/\s+/gu, ' ').trim().normalize('NFC');
  return title && title.length <= MAX_TITLE && !/[<>\p{C}]|\{\{|\}\}/u.test(title) ? title : null;
}

function safeUrl(source: Source, value: unknown): string | null {
  if (typeof value !== 'string' || value.length > 2_048) return null;
  const link = value.trim();
  if (/[\s\\\p{C}]/u.test(link)) return null;
  // Match the raw authority and path as well, so credentials, lookalike
  // domains, encoded separators and path normalization cannot hide in a link.
  const parts = /^https:\/\/([a-z0-9.]+)(\/[^?#]*)(?:[?#].*)?$/.exec(link);
  if (!parts) return null;
  try {
    const url = new URL(link);
    if (!source.hosts.some((host) => host === parts[1]) || url.pathname !== parts[2] ||
        !source.articlePath.test(url.pathname)) return null;
    const canonical = `${url.origin}${url.pathname}`;
    return canonical.length <= MAX_URL ? canonical : null;
  } catch {
    return null;
  }
}

function isoTime(value: string): number {
  const date = /^\d{4}-\d\d-\d\d(?=T(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.\d{1,3})?(?:Z|[+-]\d\d:\d\d)$)/.exec(value)?.[0];
  if (!date) return NaN;
  const calendar = Date.parse(date);
  return Number.isFinite(calendar) && new Date(calendar).toISOString().slice(0, 10) === date ? Date.parse(value) : NaN;
}

const MONTHS = 'Jan Feb Mar Apr May Jun Jul Aug Sep Oct Nov Dec'.split(' ');

function rssTime(value: string): number {
  const date = value.trim();
  const rfc = /^(?:(?:Mon|Tue|Wed|Thu|Fri|Sat|Sun), )?(\d{1,2}) ([A-Za-z]{3}) (\d{4}) (\d\d:\d\d:\d\d) (GMT|UTC|[+-]\d{4})$/.exec(date);
  if (!rfc) return isoTime(date);
  const [, day, month, year, time, zone] = rfc;
  const monthNumber = MONTHS.indexOf(month) + 1;
  if (!monthNumber) return NaN;
  const offset = zone === 'UTC' || zone === 'GMT' ? 'Z' : `${zone.slice(0, 3)}:${zone.slice(3)}`;
  return isoTime(`${year}-${String(monthNumber).padStart(2, '0')}-${day.padStart(2, '0')}T${time}${offset}`);
}

/** Revalidate the public citation and copy only its safe metadata, including when reading older posts. */
export function copyPublicFeedNews(news: FeedNews): FeedNews | null {
  const symbol = ticker(news?.symbol);
  const source = SOURCES.find(({ publisher }) => publisher === news?.publisher);
  if (!symbol || !source) return null;
  const title = safeTitle(news.title);
  const url = safeUrl(source, news.url);
  const time = typeof news.publishedAt === 'string' ? isoTime(news.publishedAt) : NaN;
  if (!title || !url || !Number.isFinite(time) || !matchTicker(symbol)(title)) return null;
  return { symbol, title, publisher: source.publisher, url, publishedAt: new Date(time).toISOString() };
}

type Headline = Omit<FeedNews, 'symbol' | 'publishedAt'> & { time: number };
type Field = 'title' | 'link' | 'pubDate';
type Item = Partial<Record<Field, string | null>>;

function parseFeed(source: Source, xml: string): Headline[] {
  const parser = new SaxesParser();
  const path: string[] = [];
  const headlines: Headline[] = [];
  let items = 0;
  let rss = false;
  let item: Item | undefined;
  let field: Field | undefined;
  parser.on('doctype', () => { throw new Error('Unexpected RSS doctype'); });
  parser.on('opentag', ({ name }) => {
    path.push(name);
    if (path.length > 48) throw new Error('RSS nesting limit exceeded');
    if (path.length === 2 && path[0] === 'rss' && name === 'channel') rss = true;
    if (path.length === 3 && rss && path[1] === 'channel' && name === 'item' && items++ < MAX_ITEMS) item = {};
    if (!item) return;
    if (path.length === 4 && (name === 'title' || name === 'link' || name === 'pubDate')) {
      field = name;
      item[field] = field in item ? null : '';
    } else if (field) {
      item[field] = null; // Only accept scalar metadata, never markup.
    }
  });
  const append = (text: string) => {
    if (!item || !field || typeof item[field] !== 'string') return;
    const value = item[field] + text;
    item[field] = value.length <= 2_048 ? value : null;
  };
  parser.on('text', append);
  parser.on('cdata', append);
  parser.on('closetag', () => {
    if (path.length === 4) field = undefined;
    if (path.length === 3 && item) {
      const title = safeTitle(item.title);
      const url = safeUrl(source, item.link);
      const time = item.pubDate ? rssTime(item.pubDate) : NaN;
      if (title && url && Number.isFinite(time)) headlines.push({ title, publisher: source.publisher, url, time });
      item = undefined;
    }
    path.pop();
  });
  parser.write(xml).close();
  if (!rss) throw new Error('Expected an RSS channel');
  return headlines;
}

async function fetchFeed(source: Source, signal: AbortSignal): Promise<Headline[] | undefined> {
  let reader: ReadableStreamDefaultReader<Uint8Array> | undefined;
  try {
    const response = await fetch(source.feedUrl, { signal, redirect: 'error', cache: 'no-store', credentials: 'omit' });
    if (!response.ok || Number(response.headers.get('content-length')) > MAX_FEED_BYTES) {
      void response.body?.cancel().catch(() => undefined);
      return;
    }
    if (!response.body) return;
    reader = response.body.getReader();
    const decoder = new TextDecoder('utf-8', { fatal: true });
    let xml = '';
    let size = 0;
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > MAX_FEED_BYTES || signal.aborted) return;
      xml += decoder.decode(value, { stream: true });
    }
    return signal.aborted ? undefined : parseFeed(source, xml + decoder.decode());
  } catch {
    return undefined;
  } finally {
    void reader?.cancel().catch(() => undefined);
  }
}

type CacheEntry = { headlines?: Headline[]; expiresAt: number; pending?: Promise<Headline[] | undefined> };
const feedCache = new Map<Source, CacheEntry>();

function loadFeed(source: Source): Promise<Headline[] | undefined> {
  const cached = feedCache.get(source);
  if (cached?.pending) return cached.pending;
  if (cached && Date.now() < cached.expiresAt) return Promise.resolve(cached.headlines);

  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout>;
  const timeout = new Promise<undefined>((resolve) => {
    timer = setTimeout(() => {
      resolve(undefined);
      controller.abort();
    }, TIMEOUT_MS);
  });
  const pending = Promise.race([timeout, fetchFeed(source, controller.signal)]).then((headlines) => {
    clearTimeout(timer);
    feedCache.set(source, { headlines, expiresAt: Date.now() + (headlines ? CACHE_MS : RETRY_MS) });
    return headlines;
  });
  feedCache.set(source, { expiresAt: 0, pending });
  return pending;
}

export type ReportedAssetMove = FeedNews & { result: 'gain' | 'loss' };

/** At most one report per distinct asset, inside the actual completed return window. */
export async function getPublicFeedAssetMoves(
  symbols: readonly string[], start: number, end: number, now: number,
): Promise<ReportedAssetMove[]> {
  if (![start, end, now].every(Number.isFinite) || start >= end || end > now) return [];
  const requested = [...new Set(symbols.map(ticker).filter((symbol): symbol is string => symbol !== null))].slice(0, 8);
  if (!requested.length) return [];
  const sources = SOURCES.filter(({ publisher }) => publisher !== 'MarketWatch' || requested.some((symbol) => STOCKS.has(symbol)));
  const reports = (await Promise.all(sources.map(loadFeed))).flatMap((feed) => feed ?? [])
    .filter(({ time }) => time >= start && time <= end).sort((a, b) => b.time - a.time);
  const matches: ReportedAssetMove[] = [];
  for (const symbol of requested) {
    for (const { time, title, publisher, url } of reports) {
      if ((publisher === 'MarketWatch') !== STOCKS.has(symbol)) continue;
      const result = reportedMove(symbol, title);
      if (!result) continue;
      matches.push({ symbol, result, title, publisher, url, publishedAt: new Date(time).toISOString() });
      break;
    }
  }
  return matches;
}

/** Optional attributed headline, independent of any price or portfolio performance explanation. */
export async function getPublicFeedNews(symbols: readonly string[], now: number): Promise<FeedNews | undefined> {
  if (!Number.isFinite(now) || Math.abs(now) > 8.64e15) return;
  const requested = [...new Set(symbols.map(ticker).filter((symbol): symbol is string => symbol !== null))]
    .map((symbol) => ({ symbol, matches: matchTicker(symbol) }));
  if (!requested.length) return;
  const start = Math.floor(now / DAY_MS) * DAY_MS;
  const feeds = await Promise.all(SOURCES.filter(({ publisher }) =>
    publisher !== 'MarketWatch' || requested.some(({ symbol }) => STOCKS.has(symbol))).map(loadFeed));
  let newest: (Headline & { symbol: string }) | undefined;
  for (const feed of feeds) {
    for (const headline of feed ?? []) {
      if (headline.time < start || headline.time > now || (newest && headline.time <= newest.time)) continue;
      const asset = requested.find(({ matches }) => matches(headline.title));
      if (asset) newest = { ...headline, symbol: asset.symbol };
    }
  }
  if (!newest) return;
  const { symbol, title, publisher, url, time } = newest;
  return { symbol, title, publisher, url, publishedAt: new Date(time).toISOString() };
}
