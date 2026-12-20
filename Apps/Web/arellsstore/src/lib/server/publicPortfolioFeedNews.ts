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
const EXTRA_MOVE_SOURCES: readonly Source[] = [
  {
    publisher: 'Decrypt',
    feedUrl: 'https://decrypt.co/feed',
    hosts: ['decrypt.co', 'www.decrypt.co'],
    articlePath: /^\/\d+\/[a-z0-9-]+\/?$/,
  },
  {
    publisher: 'CryptoSlate',
    feedUrl: 'https://cryptoslate.com/feed/',
    hosts: ['cryptoslate.com', 'www.cryptoslate.com'],
    articlePath: /^\/[a-z0-9-]+\/?$/,
  },
  {
    publisher: 'Investing.com',
    feedUrl: 'https://www.investing.com/rss/news_301.rss',
    hosts: ['investing.com', 'www.investing.com'],
    articlePath: /^\/news\/[a-z0-9-]+\/[a-z0-9-]+-\d+\/?$/,
  },
  {
    publisher: 'Investing.com',
    feedUrl: 'https://www.investing.com/rss/news_25.rss',
    hosts: ['investing.com', 'www.investing.com'],
    articlePath: /^\/news\/[a-z0-9-]+\/[a-z0-9-]+-\d+\/?$/,
  },
];
const ALL_KNOWN_SOURCES: readonly Source[] = [...SOURCES, ...EXTRA_MOVE_SOURCES];
type Source = {
  publisher: string;
  feedUrl: string;
  hosts: readonly string[];
  articlePath: RegExp;
  google?: boolean;
  bing?: boolean;
};

const GOOGLE_HOSTS = ['news.google.com'] as const;
const GOOGLE_PATH = /^\/(?:rss\/)?articles\/[A-Za-z0-9._=-]+\/?$/;
const BING_PUBLISHER_HOSTS = [
  'reuters.com', 'www.reuters.com',
  'bloomberg.com', 'www.bloomberg.com',
  'cnbc.com', 'www.cnbc.com',
  'wsj.com', 'www.wsj.com',
  'ft.com', 'www.ft.com',
  'barrons.com', 'www.barrons.com',
  'forbes.com', 'www.forbes.com',
  'businessinsider.com', 'www.businessinsider.com',
  'finance.yahoo.com',
  'msn.com', 'www.msn.com',
  'fool.com', 'www.fool.com',
  'coindesk.com', 'www.coindesk.com',
  'seekingalpha.com', 'www.seekingalpha.com',
  'benzinga.com', 'www.benzinga.com',
  'investing.com', 'www.investing.com',
  'thestreet.com', 'www.thestreet.com',
  'investors.com', 'www.investors.com',
  'morningstar.com', 'www.morningstar.com',
  'zacks.com', 'www.zacks.com',
  'tipranks.com', 'www.tipranks.com',
  'fxstreet.com', 'www.fxstreet.com',
  'financefeeds.com', 'www.financefeeds.com',
  'beincrypto.com', 'www.beincrypto.com',
  'ambcrypto.com', 'www.ambcrypto.com',
  'cryptopotato.com', 'www.cryptopotato.com',
  'cryptonews.com', 'www.cryptonews.com',
  'dlnews.com', 'www.dlnews.com',
  'u.today', 'www.u.today',
  'coingape.com', 'www.coingape.com',
  'coinpedia.org', 'www.coinpedia.org',
  'newsbtc.com', 'www.newsbtc.com',
  'bitcoinist.com', 'www.bitcoinist.com',
  'zycrypto.com', 'www.zycrypto.com',
  'blockworks.co', 'www.blockworks.co',
  'unchainedcrypto.com', 'www.unchainedcrypto.com',
  'protos.com', 'www.protos.com',
  'stocktwits.com', 'www.stocktwits.com',
  '247wallst.com', 'www.247wallst.com',
  'nasdaq.com', 'www.nasdaq.com',
  'kiplinger.com', 'www.kiplinger.com',
  'abcnews.go.com', 'apnews.com', 'www.apnews.com',
] as const;
const BING_ARTICLE_PATH = /^\/[A-Za-z0-9._~/-]{2,300}$/;
const PUBLISHER_NAME = /^[A-Za-z0-9][A-Za-z0-9 .,'’&+-]{1,60}$/;

const DAY_MS = 86_400_000;
const TIMEOUT_MS = 1_400;
const GOOGLE_TIMEOUT_MS = 2_500;
const GOOGLE_BACKOFF_MS = 2 * 60_000;
const BING_TIMEOUT_MS = 2_000;
const CACHE_MS = 5 * 60_000;
const RETRY_MS = 60_000;
const MAX_FEED_BYTES = 1_048_576;
const MAX_ITEMS = 100;
const MAX_TITLE = 240;
const MAX_URL = 1_024;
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
  ['XE', word('X-Energy|X Energy')],
  ['KTOS', word('Kratos')],
  ['GATX', word('GATX')],
  ['SWKS', word('Skyworks')],
  ['NEAR', word('Near Protocol|NEAR Protocol')],
  ['MATX', word('Matson')],
]);
const PLAIN_TICKERS = new Set(
  'BTC ETH BCH BSV SOL XRP BNB ADA TRX XLM LTC XMR ZEC AVAX SHIB USDC USDT NVDA TSLA MSTR AAPL MSFT AMZN GOOGL GME GATX KTOS SWKS MATX'.split(' '),
);
const STOCKS = new Set('NVDA TSLA MSTR AAPL MSFT AMZN GOOG GOOGL GME COIN HOOD XE KTOS GATX SWKS MATX'.split(' '));
const SEARCH_NAMES: Record<string, string> = {
  BTC: 'Bitcoin', ETH: 'Ethereum', SOL: 'Solana', HYPE: 'Hyperliquid', NVDA: 'Nvidia', AAPL: 'Apple',
  MSFT: 'Microsoft', AMZN: 'Amazon', GOOGL: 'Alphabet', TSLA: 'Tesla', XE: 'X-Energy', KTOS: 'Kratos',
  GATX: 'GATX', SWKS: 'Skyworks', NEAR: 'Near Protocol', MATX: 'Matson', ZEC: 'Zcash', BNB: 'Binance Coin',
  XRP: 'XRP', DOGE: 'Dogecoin', ADA: 'Cardano', AVAX: 'Avalanche', DOT: 'Polkadot', LINK: 'Chainlink',
  COIN: 'Coinbase', MSTR: 'MicroStrategy', HOOD: 'Robinhood', META: 'Meta', NFLX: 'Netflix',
  MA: 'Mastercard', V: 'Visa',
};

function ticker(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const symbol = value.trim();
  return TICKER.test(symbol) ? symbol.toUpperCase() : null;
}

function marketTicker(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const symbol = value.trim();
  const bare = ticker(symbol);
  if (bare) return bare;
  const instrument = /^(.*?)(?:\s+\((?:spot|perp)\)|-PERP)$/i.exec(symbol);
  if (!instrument) return null;
  const base = instrument[1].split('/')[0]?.split(':').at(-1)?.trim() ?? '';
  return ticker(base);
}

/** Keep the caller's futures label, while news matching uses the underlying ticker. */
function requestedAsset(value: unknown): string | null {
  const market = marketTicker(value);
  if (!market || typeof value !== 'string') return null;
  const symbol = value.trim();
  if (/\s+\(perp\)$/i.test(symbol) || /-PERP$/i.test(symbol)) return `${market} (perp)`;
  return market;
}

function matchTicker(symbol: string): (title: string) => boolean {
  const market = marketTicker(symbol) ?? symbol;
  const escaped = market.replace(/\./g, '\\.');
  // An unfamiliar or ambiguous ticker needs an explicit cashtag.
  const cashtag = word(`\\$${escaped}(?![.-][A-Z0-9])`, 'iu');
  const plain = PLAIN_TICKERS.has(market) ? word(`${escaped}(?![.-][A-Z0-9])`, 'u') : undefined;
  const name = NAMES.get(market);
  return (title) => cashtag.test(title) || Boolean(plain?.test(title) || name?.test(title));
}

function mentionsAsset(symbol: string, title: string): boolean {
  const market = marketTicker(symbol) ?? symbol;
  return matchTicker(market)(title) || Boolean(NAMES.get(market)?.test(title));
}

export function mentionsMarketAsset(text: string): boolean {
  return [...NAMES.values()].some((name) => name.test(text));
}

// Do not infer price direction from a portfolio or a fill. Require an attributed
// price-move headline about this exact asset. Speculative and retrospective titles stay out.
const MOVE_DOWN = /\b(?:down|fell|falls?|falling|drop(?:s|ped)?|slip(?:s|ped)?|decline(?:s|d)?|sink(?:s)?|sank|tumble(?:s|d)?|plunge(?:s|d)?|slide(?:s)?|sliding|slid|slump(?:s|ed)?|selloff|sold off|rout|crash(?:es|ed)?)\b/i;
const MOVE_UP = /\b(?:up|rose|rises?|rising|jump(?:s|ed)?|climb(?:s|ed)?|surge(?:s|d)?|rall(?:y|ies|ied)|gain(?:s|ed)?|soar(?:s|ed)?|rebound(?:s|ed)?)\b/i;
const NOT_PRICE_MOVE = /\b(?:gains? market share|drops? support|raises? (?:concern|concerns)|cuts? (?:jobs|staff)|up to)\b/i;
const RETROSPECTIVE = /\b(?:last (?:week|month|year)|(?:days?|weeks?|months?|years?) ago|previous (?:week|month|year)|yesterday)\b/i;
const SPECULATIVE = /\b(?:could|might|may|would|if)\b/i;

function reportedMove(symbol: string, title: string): 'gain' | 'loss' | undefined {
  const market = marketTicker(symbol) ?? symbol;
  if (RETROSPECTIVE.test(title) || NOT_PRICE_MOVE.test(title) || SPECULATIVE.test(title)) return;
  if (title.includes('?') && !/\bwhy\b/i.test(title)) return;
  if (!mentionsAsset(market, title)) return;
  const down = MOVE_DOWN.test(title);
  const up = MOVE_UP.test(title);
  if (down === up) return;
  return down ? 'loss' : 'gain';
}

function safeTitle(value: unknown): string | null {
  if (typeof value !== 'string' || value.length > MAX_TITLE * 2) return null;
  const title = value.replace(/\s+/gu, ' ').trim().normalize('NFC');
  return title && title.length <= MAX_TITLE && !/[<>\p{C}]|\{\{|\}\}/u.test(title) ? title : null;
}

function safePublisher(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const cleaned = value.replace(/\s+/gu, ' ').trim()
    .replace(/\s+(?:[-–—|:]\s+.*|Breaking News\b.*)$/iu, '')
    .trim();
  return PUBLISHER_NAME.test(cleaned) ? cleaned : null;
}

function cleanHeadline(title: string, publisher: string | null): string | null {
  let cleaned = title
    .replace(/^(?:video|watch|live|breaking|analysis|opinion|update)\s*[:|-]?\s+/iu, '')
    .trim();
  if (publisher) {
    const escaped = publisher.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    cleaned = cleaned.replace(new RegExp(`\\s+[-–—|]\\s+${escaped}(?:\\s+[-–—|].*)?$`, 'iu'), '').trim();
  }
  return safeTitle(cleaned);
}

function splitGoogleTitle(title: string): { title: string; publisher: string | null } {
  const match = /^(.*) - ([^-]{2,60})$/.exec(title);
  if (!match) return { title, publisher: null };
  const publisher = safePublisher(match[2]);
  const headline = cleanHeadline(match[1], publisher);
  return publisher && headline ? { title: headline, publisher } : { title, publisher: null };
}

function safeUrl(source: Source, value: unknown): string | null {
  if (typeof value !== 'string' || value.length > 2_048) return null;
  let link = value.trim();
  if (source.bing && /^https?:\/\/(?:www\.)?bing\.com\/news\/apiclick\.aspx\?/i.test(link)) {
    try {
      const target = new URL(link).searchParams.get('url');
      if (!target) return null;
      link = target.trim();
    } catch {
      return null;
    }
  }
  if (/[\s\\\p{C}]/u.test(link)) return null;
  // Match the raw authority and path as well, so credentials, lookalike
  // domains, encoded separators and path normalization cannot hide in a link.
  const parts = /^https:\/\/([a-z0-9.-]+)(\/[^?#]*)(?:[?#].*)?$/.exec(link);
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
  if (/^\d{4}-\d\d-\d\d \d\d:\d\d:\d\d$/.test(date)) return isoTime(`${date.replace(' ', 'T')}Z`);
  const rfc = /^(?:(?:Mon|Tue|Wed|Thu|Fri|Sat|Sun), )?(\d{1,2}) ([A-Za-z]{3}) (\d{4}) (\d\d:\d\d:\d\d) (GMT|UTC|[+-]\d{4})$/.exec(date);
  if (!rfc) return isoTime(date);
  const [, day, month, year, time, zone] = rfc;
  const monthNumber = MONTHS.indexOf(month) + 1;
  if (!monthNumber) return NaN;
  const offset = zone === 'UTC' || zone === 'GMT' ? 'Z' : `${zone.slice(0, 3)}:${zone.slice(3)}`;
  return isoTime(`${year}-${String(monthNumber).padStart(2, '0')}-${day.padStart(2, '0')}T${time}${offset}`);
}

function googleSource(query: string): Source {
  return {
    publisher: '',
    feedUrl: `https://news.google.com/rss/search?q=${encodeURIComponent(query)}&hl=en-US&gl=US&ceid=US:en`,
    hosts: GOOGLE_HOSTS,
    articlePath: GOOGLE_PATH,
    google: true,
  };
}

function bingSource(query: string): Source {
  return {
    publisher: '',
    feedUrl: `https://www.bing.com/news/search?q=${encodeURIComponent(query)}&format=rss`,
    hosts: BING_PUBLISHER_HOSTS,
    articlePath: BING_ARTICLE_PATH,
    bing: true,
  };
}

function utcDay(time: number): string {
  return new Date(time).toISOString().slice(0, 10);
}

function searchName(symbol: string): string {
  const market = marketTicker(symbol) ?? symbol;
  const display = SEARCH_NAMES[market];
  return display && display.toUpperCase() !== market ? display : market;
}

/** Revalidate the public citation and copy only its safe metadata, including when reading older posts. */
export function copyPublicFeedNews(news: FeedNews): FeedNews | null {
  const symbol = requestedAsset(news?.symbol);
  const market = marketTicker(news?.symbol);
  if (!symbol || !market) return null;
  const title = safeTitle(news.title);
  const time = typeof news.publishedAt === 'string' ? isoTime(news.publishedAt) : NaN;
  if (!title || !Number.isFinite(time) || !mentionsAsset(market, title)) return null;
  const known = ALL_KNOWN_SOURCES.find(({ publisher }) => publisher === news?.publisher);
  if (known) {
    const url = safeUrl(known, news.url);
    return url ? { symbol, title, publisher: known.publisher, url, publishedAt: new Date(time).toISOString() } : null;
  }
  const publisher = safePublisher(news.publisher);
  if (!publisher) return null;
  const url = safeUrl(googleSource(symbol), news.url) ?? safeUrl(bingSource(symbol), news.url);
  if (!url) return null;
  return { symbol, title, publisher, url, publishedAt: new Date(time).toISOString() };
}

type Headline = Omit<FeedNews, 'symbol' | 'publishedAt'> & { time: number };
type Field = 'title' | 'link' | 'pubDate' | 'source';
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
    if (path.length === 4 && (name === 'title' || name === 'link' || name === 'pubDate' ||
        (source.google && name === 'source') || (source.bing && name === 'News:Source'))) {
      field = name === 'News:Source' ? 'source' : name;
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
      let title = safeTitle(item.title);
      let publisher = source.publisher;
      if (source.google && title) {
        const split = splitGoogleTitle(title);
        publisher = safePublisher(item.source) ?? split.publisher ?? '';
        title = cleanHeadline(split.title, publisher || split.publisher);
      } else if (source.bing && title) {
        publisher = safePublisher(item.source) ?? '';
        title = cleanHeadline(title, publisher || null);
      } else if (title) {
        title = cleanHeadline(title, publisher || null);
      }
      const url = safeUrl(source, item.link);
      const time = item.pubDate ? rssTime(item.pubDate) : NaN;
      if (title && url && Number.isFinite(time) && publisher) {
        headlines.push({ title, publisher, url, time });
      }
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
    const response = await fetch(source.feedUrl, {
      signal, redirect: 'error', cache: 'no-store', credentials: 'omit',
      headers: source.google || source.bing ? { 'User-Agent': 'ArellsFeed/1.0' } : undefined,
    });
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
const feedCache = new Map<string, CacheEntry>();
let googleBackoffUntil = 0;

function loadFeed(source: Source, timeoutMs = TIMEOUT_MS): Promise<Headline[] | undefined> {
  const cached = feedCache.get(source.feedUrl);
  if (cached?.pending) return cached.pending;
  if (cached && Date.now() < cached.expiresAt) return Promise.resolve(cached.headlines);

  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout>;
  const timeout = new Promise<undefined>((resolve) => {
    timer = setTimeout(() => {
      resolve(undefined);
      controller.abort();
    }, timeoutMs);
  });
  const pending = Promise.race([timeout, fetchFeed(source, controller.signal)]).then((headlines) => {
    clearTimeout(timer);
    if (source.google && headlines === undefined) {
      googleBackoffUntil = Date.now() + GOOGLE_BACKOFF_MS;
    }
    feedCache.set(source.feedUrl, { headlines, expiresAt: Date.now() + (headlines ? CACHE_MS : RETRY_MS) });
    return headlines;
  });
  feedCache.set(source.feedUrl, { expiresAt: 0, pending });
  return pending;
}

export type ReportedAssetMove = FeedNews & { result: 'gain' | 'loss' };

const CRYPTO_ONLY_RSS = new Set(['Cointelegraph', 'The Block', 'Decrypt', 'CryptoSlate']);

function pickMoves(
  requested: readonly string[], reports: Headline[], direction?: 'gain' | 'loss',
): ReportedAssetMove[] {
  const matches: ReportedAssetMove[] = [];
  for (const symbol of requested) {
    for (const { time, title, publisher, url } of reports) {
      const market = marketTicker(symbol) ?? symbol;
      if (publisher === 'MarketWatch' && !STOCKS.has(market)) continue;
      if (CRYPTO_ONLY_RSS.has(publisher) && STOCKS.has(market)) continue;
      const result = reportedMove(symbol, title);
      if (!result || (direction && result !== direction)) continue;
      matches.push({ symbol, result, title, publisher, url, publishedAt: new Date(time).toISOString() });
      break;
    }
  }
  return matches;
}

async function searchAssetNews(symbol: string, after: string, before: string): Promise<Headline[] | undefined> {
  if (Date.now() >= googleBackoffUntil) {
    const google = await loadFeed(googleSource(`${searchName(symbol)} after:${after} before:${before}`), GOOGLE_TIMEOUT_MS);
    if (google !== undefined) return google;
  }
  const market = marketTicker(symbol) ?? symbol;
  const query = STOCKS.has(market) ? `${searchName(symbol)} stock` : `${searchName(symbol)} price`;
  return loadFeed(bingSource(query), BING_TIMEOUT_MS);
}

async function collectAssetMoves(
  requested: readonly string[], start: number, end: number, includeRss: boolean, direction?: 'gain' | 'loss',
): Promise<ReportedAssetMove[]> {
  const after = utcDay(start);
  const before = utcDay(end + DAY_MS);
  const searchFeeds = await Promise.all(requested.map((symbol) => searchAssetNews(symbol, after, before)));
  const rssSources = includeRss
    ? ALL_KNOWN_SOURCES.filter(({ publisher }) =>
        publisher !== 'MarketWatch' || requested.some((symbol) => STOCKS.has(marketTicker(symbol) ?? symbol)))
    : [];
  const rssFeeds = await Promise.all(rssSources.map((source) => loadFeed(source)));
  const reports = [...searchFeeds, ...rssFeeds].flatMap((feed) => feed ?? [])
    .filter(({ time }) => time >= start && time <= end).sort((a, b) => b.time - a.time);
  return pickMoves(requested, reports, direction);
}

/** At most one report per distinct asset. Search the requested window first, then earlier days. */
export async function getPublicFeedAssetMoves(
  symbols: readonly string[], start: number, end: number, now: number, direction?: 'gain' | 'loss',
): Promise<ReportedAssetMove[]> {
  if (![start, end, now].every(Number.isFinite) || start >= end || end > now) return [];
  const requested = [...new Set(symbols.map(requestedAsset).filter((symbol): symbol is string => symbol !== null))].slice(0, 8);
  if (!requested.length) return [];
  const found = await collectAssetMoves(requested, start, end, true, direction);
  const have = new Set(found.map(({ symbol }) => symbol));
  const missing = requested.filter((symbol) => !have.has(symbol));
  if (!missing.length || start <= DAY_MS) return found;
  const older = await collectAssetMoves(missing, Math.max(0, start - 14 * DAY_MS), start - 1, true, direction);
  const bySymbol = new Map([...older, ...found].map((report) => [report.symbol, report]));
  return requested.flatMap((symbol) => {
    const report = bySymbol.get(symbol);
    return report ? [report] : [];
  });
}

/** Optional attributed headline, independent of any price or portfolio performance explanation. */
export async function getPublicFeedNews(symbols: readonly string[], now: number): Promise<FeedNews | undefined> {
  if (!Number.isFinite(now) || Math.abs(now) > 8.64e15) return;
  const requested = [...new Set(symbols.map(requestedAsset).filter((symbol): symbol is string => symbol !== null))]
    .map((symbol) => ({ symbol, matches: matchTicker(symbol) }));
  if (!requested.length) return;
  const start = Math.floor(now / DAY_MS) * DAY_MS;
  const feeds = await Promise.all(SOURCES.filter(({ publisher }) =>
    publisher !== 'MarketWatch' || requested.some(({ symbol }) => STOCKS.has(marketTicker(symbol) ?? symbol))).map((source) => loadFeed(source)));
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
