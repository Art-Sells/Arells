import { displaySymbol } from './publicPortfolio';

/**
 * Trusted display names for vault/fund tickers. Prefer these over free-form model invention.
 * Tickers without an entry keep their ticker (after displaySymbol cleanup).
 */
const CRYPTO_NAMES: Record<string, string> = {
  // Majors / L1–L2
  BTC: 'Bitcoin',
  ETH: 'Ethereum',
  BCH: 'Bitcoin Cash',
  BSV: 'Bitcoin SV',
  ETC: 'Ethereum Classic',
  SOL: 'Solana',
  BNB: 'Binance Coin',
  DOGE: 'Dogecoin',
  ADA: 'Cardano',
  LINK: 'Chainlink',
  TRX: 'TRON',
  XLM: 'Stellar',
  LTC: 'Litecoin',
  XMR: 'Monero',
  ZEC: 'Zcash',
  AVAX: 'Avalanche',
  DOT: 'Polkadot',
  TON: 'Toncoin',
  ATOM: 'Cosmos',
  SHIB: 'Shiba Inu',
  USDC: 'USD Coin',
  USDT: 'Tether',
  XRP: 'XRP',
  SUI: 'Sui',
  APT: 'Aptos',
  SEI: 'Sei',
  TIA: 'Celestia',
  INJ: 'Injective',
  FIL: 'Filecoin',
  ICP: 'Internet Computer',
  NEAR: 'Near Protocol',
  NEO: 'Neo',
  HBAR: 'Hedera',
  ALGO: 'Algorand',
  VET: 'VeChain',
  EGLD: 'MultiversX',
  FTM: 'Fantom',
  OP: 'Optimism',
  ARB: 'Arbitrum',
  MATIC: 'Polygon',
  POL: 'Polygon',
  STX: 'Stacks',
  IMX: 'Immutable',
  // DeFi / infra
  HYPE: 'Hyperliquid',
  STRK: 'Starknet',
  ENA: 'Ethena',
  AAVE: 'Aave',
  UNI: 'Uniswap',
  MKR: 'Maker',
  CRV: 'Curve',
  LDO: 'Lido',
  COMP: 'Compound',
  SNX: 'Synthetix',
  PENDLE: 'Pendle',
  ONDO: 'Ondo',
  MORPHO: 'Morpho',
  EIGEN: 'EigenLayer',
  RUNE: 'THORChain',
  JUP: 'Jupiter',
  PYTH: 'Pyth',
  DYDX: 'dYdX',
  GMX: 'GMX',
  ZRO: 'LayerZero',
  LAYER: 'Solayer',
  // Newer / HL commons
  PURR: 'Purr',
  WLD: 'Worldcoin',
  TAO: 'Bittensor',
  FET: 'Fetch.ai',
  RENDER: 'Render',
  RNDR: 'Render',
  KAS: 'Kaspa',
  S: 'Sonic',
  FARTCOIN: 'Fartcoin',
  PUMP: 'Pump.fun',
  TRUMP: 'Official Trump',
  MELANIA: 'Melania Meme',
  WIF: 'dogwifhat',
  BONK: 'Bonk',
  PEPE: 'Pepe',
  KPEPE: 'Pepe',
  POPCAT: 'Popcat',
  PNUT: 'Peanut',
  GOAT: 'Goatseus Maximus',
  MOODENG: 'Moo Deng',
  AI16Z: 'ai16z',
  AIXBT: 'AIXBT',
  VIRTUAL: 'Virtuals',
  BERA: 'Berachain',
  MOVE: 'Movement',
  INIT: 'Initia',
  KAITO: 'Kaito',
  LINEA: 'Linea',
  ZK: 'ZKsync',
  BLAST: 'Blast',
  MANTA: 'Manta',
  ALT: 'AltLayer',
  REZ: 'Renzo',
  ETHFI: 'Ether.fi',
  W: 'Wormhole',
  JTO: 'Jito',
  RAY: 'Raydium',
  ORCA: 'Orca',
  CFX: 'Conflux',
  NOT: 'Notcoin',
  MEW: 'cat in a dogs world',
  BRETT: 'Brett',
  TOSHI: 'Toshi',
  MOG: 'Mog Coin',
  SPX: 'SPX6900',
  GRIFFAIN: 'Griffain',
  VVV: 'Venice',
  WLFI: 'World Liberty Financial',
  XPL: 'Plasma',
  MON: 'Monad',
  LIT: 'Lighter',
  HYPER: 'Hyperlane',
  NIL: 'Nillion',
  PROVE: 'Succinct',
  RESOLV: 'Resolv',
  SYRUP: 'Maple',
  SKY: 'Sky',
  PAXG: 'PAX Gold',
};

const EQUITY_NAMES: Record<string, string> = {
  // Equities / funds (StockFit + HIP-3 style)
  NVDA: 'Nvidia',
  SPCX: 'SpaceX',
  AAPL: 'Apple',
  MSFT: 'Microsoft',
  AMZN: 'Amazon',
  GOOGL: 'Alphabet',
  GOOG: 'Alphabet',
  GME: 'GameStop',
  TSLA: 'Tesla',
  COIN: 'Coinbase',
  MSTR: 'MicroStrategy',
  HOOD: 'Robinhood',
  META: 'Meta',
  NFLX: 'Netflix',
  AMD: 'AMD',
  INTC: 'Intel',
  AVGO: 'Broadcom',
  CRM: 'Salesforce',
  ORCL: 'Oracle',
  JPM: 'JPMorgan',
  V: 'Visa',
  MA: 'Mastercard',
  DIS: 'Disney',
  BA: 'Boeing',
  CAT: 'Caterpillar',
  GE: 'GE',
  F: 'Ford',
  GM: 'General Motors',
  GRMN: 'Garmin',
  GATX: 'GATX',
  MATX: 'Matson',
  ARCT: 'Arcturus',
  SWKS: 'Skyworks',
  KTOS: 'Kratos',
  XE: 'X-Energy',
  QRVO: 'Qorvo',
  TXN: 'Texas Instruments',
  ADI: 'Analog Devices',
  KLAC: 'KLA',
  LRCX: 'Lam Research',
  ASML: 'ASML',
  TSM: 'TSMC',
  JNJ: 'Johnson & Johnson',
  COST: 'Costco',
  WMT: 'Walmart',
  PLTR: 'Palantir',
  SMCI: 'Super Micro',
  ARM: 'Arm',
  MU: 'Micron',
  QCOM: 'Qualcomm',
  AMAT: 'Applied Materials',
  LLY: 'Eli Lilly',
  UNH: 'UnitedHealth',
  XOM: 'Exxon Mobil',
  CVX: 'Chevron',
  // Country / region ETFs (iShares and common peers)
  EWJ: 'iShares Japan ETF',
  EWC: 'iShares Canada ETF',
  EWA: 'iShares Australia ETF',
  EWU: 'iShares UK ETF',
  EWG: 'iShares Germany ETF',
  EWQ: 'iShares France ETF',
  EWH: 'iShares Hong Kong ETF',
  EWT: 'iShares Taiwan ETF',
  EWY: 'iShares Korea ETF',
  EWW: 'iShares Mexico ETF',
  EWI: 'iShares Italy ETF',
  EWP: 'iShares Spain ETF',
  EWS: 'iShares Singapore ETF',
  EWD: 'iShares Sweden ETF',
  EWL: 'iShares Switzerland ETF',
  EWN: 'iShares Netherlands ETF',
  INDA: 'iShares India ETF',
  MCHI: 'iShares China ETF',
  FXI: 'China Large-Cap ETF',
  EEM: 'Emerging Markets ETF',
  EFA: 'EAFE ETF',
  IWM: 'Russell 2000 ETF',
  QQQ: 'Nasdaq-100 ETF',
  SPY: 'S&P 500 ETF',
  VOO: 'Vanguard S&P 500 ETF',
  VTI: 'Vanguard Total Stock ETF',
  ARKK: 'ARK Innovation ETF',
  ARKW: 'ARK Next Gen Internet ETF',
  XLF: 'Financial Select Sector ETF',
  XLK: 'Technology Select Sector ETF',
  XLE: 'Energy Select Sector ETF',
};

const NAMES: Record<string, string> = { ...CRYPTO_NAMES, ...EQUITY_NAMES };

/** Base ticker from HL labels like "HYPE (perp)", "PURR/USDC (spot)", "BTC-PERP", or "HYPE futures". */
export function assetTicker(symbol: string): string {
  const shown = displaySymbol(symbol).replace(/\s+futures$/i, '').replace(/-PERP$/i, '').trim();
  return (shown.split('/')[0] ?? shown).trim().toUpperCase();
}

/** Stablecoins and cash-equivalent tickers excluded from portfolio holdings on all profiles. */
const STABLECOINS = new Set([
  'USDC', 'USDT', 'USDT0', 'DAI', 'BUSD', 'TUSD', 'USDP', 'GUSD', 'PYUSD', 'FDUSD',
  'USDE', 'FRAX', 'LUSD', 'EURC', 'EURT', 'RLUSD', 'USDH', 'USD0', 'USDD', 'SUSD',
  'CRVUSD', 'GHO', 'USDG', 'USDS', 'USYC', 'BUIDL', 'USD', 'CASH',
]);

export function isStablecoin(symbol: string): boolean {
  return STABLECOINS.has(assetTicker(symbol));
}

const CRYPTO_ETFS = new Set([
  'BITB', 'IBIT', 'ETHA', 'BITO', 'GBTC', 'FBTC', 'ARKB',
  'BTCO', 'HODL', 'EZBC', 'BRRR', 'BTCW', 'ETHE', 'FETH', 'ETHW', 'ETHV', 'QETH', 'CETH',
]);

/** True when a ticker or holding symbol represents a crypto asset, crypto perp/spot, or crypto ETF. */
export function isCryptoSymbol(symbol: string): boolean {
  const trimmed = symbol.trim();
  if (!trimmed) return false;
  // Main Hyperliquid perps/spot are crypto; HIP-3 builder markets (“xyz:NVDA (perp)”) follow their underlying ticker.
  const hip3 = /^[a-z0-9]+:(?=[A-Za-z])/i.test(trimmed);
  if (!hip3 && /\((?:spot|perp)\)$/i.test(trimmed)) return true;
  const ticker = assetTicker(trimmed).toUpperCase();
  return ticker in CRYPTO_NAMES || CRYPTO_ETFS.has(ticker);
}

/**
 * Issuer lines from StockFit are long ("MICROSOFT CORP COMMON STOCK…").
 * Keep a short proper name when possible; otherwise null (caller falls back to ticker).
 */
export function cleanIssuerName(raw: string): string | null {
  let text = raw.trim();
  if (!text) return null;
  // Drop listing parentheticals like "(Class A)" or "(ADR)" before anything else so no "(" is left behind.
  text = text.replace(/\(.*$/, ' ');
  text = text.split(/\b(?:COMMON STOCK|ORDINARY SHARE|CAPITAL STOCK|CLASS [A-Z]\b)/i)[0]?.trim() ?? text;
  text = text
    .replace(/\b(?:INCORPORATED|INC|CORP|LTD|PLC|LLC|LP|CO|COMPANY|HOLDINGS|GROUP|THE)\.?\b/gi, ' ')
    .replace(/\s+N\.?V\.?$/i, ' ')
    .replace(/\s+/g, ' ')
    .replace(/^[\s,./()&-]+|[\s,./()&-]+$/g, '')
    .trim();
  if (text.length < 2 || text.length > 40) return null;
  // Short all-caps single tokens (PDD, AMD, NXP) are tickers or acronyms; keep them as written.
  const acronym = /^[A-Z0-9]{2,4}$/.test(text);
  if (!acronym && /^[A-Z0-9 .&'+/-]+$/.test(text)) {
    text = text.toLowerCase().replace(/\b[a-z]/g, (ch) => ch.toUpperCase());
  }
  text = text.replace(/\s+(?:Class\s+)?[A-Z]$/i, '').trim();
  return text.length >= 2 ? text : null;
}

/** Hyperliquid spotMeta.fullName is often a meme slogan — only keep short proper names. */
export function usableHyperliquidFullName(fullName: string, ticker: string): string | null {
  const text = fullName.trim();
  if (text.length < 2 || text.length > 32) return null;
  if (/[.!?]/.test(text)) return null;
  if (/^(take |buy |sell |the |a |an )/i.test(text)) return null;
  if (text.toUpperCase() === ticker.toUpperCase()) return null;
  if (!/^[\p{L}][\p{L}\p{N} .&'+/-]*$/u.test(text)) return null;
  return text;
}

/**
 * Resolve a badge/discussion label for a symbol.
 * `knownName` wins when provided (StockFit issuer name or validated HL fullName).
 */
function futuresLabel(symbol: string) {
  const shown = displaySymbol(symbol);
  return /\s+futures$/i.test(shown) || /\s+\(perp\)$/i.test(symbol.trim()) || /-PERP$/i.test(symbol.trim());
}

function withFutures(label: string, futures: boolean) {
  const base = label.replace(/\s+futures$/i, '').trim();
  return futures ? `${base} futures` : base;
}

export function assetDisplayName(symbol: string, knownName?: string | null): string {
  const ticker = assetTicker(symbol);
  const mapped = NAMES[ticker];
  const rawKnown = knownName?.trim().replace(/^[a-z0-9]+:(?=[A-Za-z])/i, '') ?? '';
  const cleaned = rawKnown ? cleanIssuerName(rawKnown) ?? rawKnown : null;
  const futures = futuresLabel(symbol);
  if (cleaned && cleaned.length >= 2) {
    const bareCleaned = cleaned.replace(/\s+futures$/i, '').trim();
    if (mapped && (bareCleaned.toLowerCase() === mapped.toLowerCase() || bareCleaned.toUpperCase() === ticker)) {
      return withFutures(mapped, futures);
    }
    return withFutures(cleaned, futures);
  }
  const shown = displaySymbol(symbol);
  const base = mapped ?? (futures ? shown.replace(/\s+futures$/i, '') : shown);
  return withFutures(base, futures);
}

function escapeRegExp(value: string) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** Ticker + display name forms that count as citing the same verified asset. */
export function assetAliases(symbol: string, knownName?: string | null): string[] {
  const ticker = assetTicker(symbol);
  const name = assetDisplayName(symbol, knownName);
  const aliases = new Set<string>([ticker, name].filter(Boolean));
  if (knownName?.trim()) aliases.add(withFutures(knownName.trim(), /\s+futures$/i.test(name)));
  if (/\s+futures$/i.test(name)) aliases.add(`${ticker} futures`);
  return [...aliases];
}

/** True when prose names the spot coin or ticker and leaves a futures holding unlabeled. */
export function namesFuturesAsSpot(text: string, symbol: string, knownName?: string | null): boolean {
  const name = assetDisplayName(symbol, knownName);
  if (!/\s+futures$/i.test(name)) return false;
  const base = name.replace(/\s+futures$/i, '');
  const ticker = assetTicker(symbol);
  const spoken = text.replace(/\{\{[^}]+\}\}/g, ' ');
  const bareName = new RegExp(`\\b${escapeRegExp(base)}\\b(?!\\s+futures\\b)(?![ -](?:Cash|SV|Gold|Diamond|ABC)\\b)`, 'i');
  const bareTicker = new RegExp(`\\b${escapeRegExp(ticker)}\\b(?!\\s+futures\\b)`);
  return spoken.split(/[.!?]\s+/).some((sentence) => bareName.test(sentence) || bareTicker.test(sentence));
}

export function textMentionsAsset(text: string, symbol: string, knownName?: string | null): boolean {
  return assetAliases(symbol, knownName).some((alias) => new RegExp(`\\b${escapeRegExp(alias)}\\b`, 'i').test(text));
}

/** Short ticker-like labels (XE, GATX) that need a “What is …?” beat in discussions. */
export function isOpaqueAssetLabel(label: string, ticker?: string): boolean {
  const text = label.trim();
  if (!text) return true;
  if (ticker && text.toUpperCase() === ticker.toUpperCase()) return true;
  return /^[A-Z][A-Z0-9]{1,4}$/.test(text);
}

/**
 * Decision assets that still need a “What is …?” beat.
 * Use the resolved API/map name: Hyperliquid, Bitcoin, and Nvidia skip it.
 * Ask only when the spoken label is still the ticker itself.
 */
export function decisionNeedsAcronymClarify(label: string, ticker: string): boolean {
  const code = assetTicker(ticker);
  if (!code) return true;
  return isOpaqueAssetLabel(label, code);
}

const KEEP_TICKERS = new Set(['AI', 'ETF', 'ETFS', 'IPO', 'USD', 'UTC']);

/**
 * Rewrite known ALL-CAPS tickers in prose to company/asset names.
 * `extras` covers snapshot/HL names not yet in the static map (ticker → display name).
 */
export function preferAssetNamesInProse(text: string, extras?: Readonly<Record<string, string>>): string {
  return text.replace(/\b[A-Z][A-Z0-9]{1,19}\b/g, (token) => {
    if (KEEP_TICKERS.has(token) || KEEP_TICKERS.has(token.toUpperCase())) return token;
    if (decisionNeedsAcronymClarify(NAMES[token] ?? token, token)) return token;
    const extra = extras?.[token] ?? extras?.[token.toUpperCase()];
    if (extra && extra.trim() && extra.toUpperCase() !== token) return extra.trim();
    return NAMES[token] ?? token;
  });
}
