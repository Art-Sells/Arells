import type { FeedPerformance, FeedReplyTrade } from '../agentFeed';
import { assetAliases, assetDisplayName, assetTicker, isStablecoin, namesFuturesAsSpot, textMentionsAsset } from '../assetDisplayName';
import { FEED_RETURN_TOKEN } from '../feedReturn';
import { DISCUSSION_SAMPLE_TOLERANCE_MS, feedAssetKey, type PublicPortfolioAgent, type PublicPortfolioSnapshot, type PublicPortfolioTrade } from '../publicPortfolio';
import { isSpokenThankYou, SPOKEN_HELP_QUESTION, SPOKEN_THANKS_GUIDANCE, spokenHelpReaction } from './agentConversationFacts';
import type { FeedTextContext } from './agentFeedText';
import { mentionsMarketAsset } from './publicPortfolioFeedNews';

const DAY = 86_400_000;
const MAX_HOLDINGS = 512;
const MAX_TRADES = 10_000;
const TWO_WEEKS = 14 * DAY;
const TEN_YEARS = 10 * 365 * DAY;
const SYMBOL = /^[\p{L}\p{N}][\p{L}\p{N}./:+_-]{0,60}(?: \((?:spot|perp)\))?$/u;
const TRADE_ID = /^[a-zA-Z0-9][a-zA-Z0-9:_.\/-]{0,159}$/;
const ACTIONS = new Set<PublicPortfolioTrade['action']>([
  'bought', 'sold', 'opened-long', 'closed-long', 'opened-short', 'closed-short',
]);

export type PublicFeedEvidence = {
  agent: PublicPortfolioAgent;
  performance: FeedPerformance;
  cohort: string;
  periodStart: number;
  periodEnd: number;
  observedAt: number;
  holdings: string[];
  /** Every current holding, including names the short discussion list leaves out. */
  held: string[];
  /** Verified portfolio holding tenure in years, when available on the snapshot. */
  historyYears?: number | null;
  /** Feed asset key → trusted display name from the snapshot (StockFit / validated HL). */
  assetNames: Record<string, string>;
  profitableAssets: string[];
  periodAssetOutcomes: Map<string, 'gain' | 'loss'>;
  trade: FeedReplyTrade | null;
  /** Most recent verified sell. Optional beside the required buy. */
  sale: FeedReplyTrade | null;
  /** Strongest realized gain, or the smallest realized loss if no asset gained. */
  history: { symbol: string; realizedPnlUsd: number; tradeCount: number } | null;
};

/** Resolve a discussion label using snapshot names when the static map has no entry. */
export function evidenceAssetName(evidence: PublicFeedEvidence, symbol: string): string {
  const key = feedAssetKey(symbol) || symbol;
  return assetDisplayName(key, evidence.assetNames[key] ?? evidence.assetNames[symbol]);
}

function parseTime(value: unknown): number {
  if (typeof value !== 'string' ||
    !/^\d{4}-\d\d-\d\d(?:T\d\d:\d\d:\d\d(?:\.\d{1,3})?(?:Z|[+-]\d\d:\d\d))?$/.test(value)) return NaN;
  const date = value.slice(0, 10);
  const calendar = Date.parse(date);
  if (!Number.isFinite(calendar) || new Date(calendar).toISOString().slice(0, 10) !== date || value.slice(11, 13) === '24') {
    return NaN;
  }
  return Date.parse(value);
}

function tradeSymbol(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const symbol = value.trim();
  return SYMBOL.test(symbol) ? symbol : null;
}

function publicSourceUrl(value: unknown): value is string {
  if (typeof value !== 'string' || value.length > 512 || !value.startsWith('https://') || /[\s\\]/.test(value)) return false;
  try {
    const url = new URL(value);
    return !!url.hostname && !url.username && !url.password;
  } catch {
    return false;
  }
}

export function copyPublicReplyTrade(value: FeedReplyTrade): FeedReplyTrade | null {
  const symbol = tradeSymbol(value?.symbol);
  if (!symbol || typeof value.id !== 'string' || !TRADE_ID.test(value.id) || !ACTIONS.has(value.action) ||
    !Number.isFinite(parseTime(value.occurredAt)) || !publicSourceUrl(value.sourceUrl) ||
    (value.realizedPnlUsd !== null && !Number.isFinite(value.realizedPnlUsd))) return null;
  return {
    id: value.id,
    symbol,
    action: value.action,
    occurredAt: value.occurredAt,
    realizedPnlUsd: value.realizedPnlUsd,
    sourceUrl: value.sourceUrl,
  };
}

export function copyPublicPerformance(value: FeedPerformance): FeedPerformance {
  return {
    changePercent: value.changePercent, periodStart: value.periodStart, periodEnd: value.periodEnd,
  };
}

/** Snapshot performance is the adapter's verified 24hr percentage; USD PnL is not a percentage or a substitute. */
function periodFitsDiscussionDay(
  discussionDay: string,
  periodStart: number,
  periodEnd: number,
  now: number,
) {
  const nominalStart = parseTime(discussionDay);
  return /^\d{4}-\d\d-\d\d$/.test(discussionDay) &&
    Number.isFinite(nominalStart) &&
    Math.abs(periodStart - nominalStart) <= DISCUSSION_SAMPLE_TOLERANCE_MS &&
    Math.abs(periodEnd - (nominalStart + DAY)) <= DISCUSSION_SAMPLE_TOLERANCE_MS &&
    nominalStart + DAY <= now;
}

export type MemberSnapshotInput = {
  positions: readonly { symbol: string; marketValue?: number }[];
  activities: readonly { id: string; symbol: string | null; type: string; time: string }[];
};

/** Converts a connected member's consented holdings, trades, and live return into the public feed snapshot shape. */
export function memberSnapshotToPublicSnapshot(
  snapshot: MemberSnapshotInput,
  sharedSymbols: readonly string[],
  performance: FeedPerformance,
  now = Date.now(),
  lookbackDays = 0,
): PublicPortfolioSnapshot {
  const consented = new Set(sharedSymbols.map((s) => s.trim().toUpperCase()).filter(Boolean));
  const seenHoldings = new Set<string>();
  const holdings: PublicPortfolioSnapshot['holdings'] = [];
  for (const position of snapshot.positions) {
    const symbol = position.symbol.trim().toUpperCase();
    if (!symbol || !consented.has(symbol) || isStablecoin(symbol) || seenHoldings.has(symbol)) continue;
    seenHoldings.add(symbol);
    holdings.push({ symbol, tone: 'neutral' });
  }
  const trades: PublicPortfolioTrade[] = [];
  for (const activity of snapshot.activities) {
    if (activity.type !== 'BUY' && activity.type !== 'SELL') continue;
    const symbol = activity.symbol?.trim().toUpperCase() ?? '';
    if (!symbol || !consented.has(symbol) || isStablecoin(symbol)) continue;
    trades.push({
      id: activity.id,
      symbol,
      action: activity.type === 'BUY' ? 'bought' : 'sold',
      occurredAt: activity.time,
      realizedPnlUsd: null,
    });
  }
  return {
    observedAt: new Date(now).toISOString(),
    performance,
    discussionLookbackDays: lookbackDays,
    pnlUsd: { '24hr': null, '1wk': null, '1mnth': null, '3mnth': null, '1yr': null },
    holdings,
    trades,
  };
}

export function buildPublicFeedEvidence(
  agent: PublicPortfolioAgent,
  snapshot: PublicPortfolioSnapshot | null | undefined,
  now: number,
): PublicFeedEvidence | null {
  // Holdings already exclude stablecoins, so an empty list means a stablecoin-only or empty portfolio: nothing to discuss.
  if (!snapshot || (snapshot.holdingsUnavailable !== true && Array.isArray(snapshot.holdings) && !snapshot.holdings.length)) {
    return null;
  }
  // Prefer a completed discussion day; if that window is still open or invalid, use the rolling 24h sample.
  const samples: { performance: NonNullable<PublicPortfolioSnapshot['performance']>; discussionDay?: string }[] = [];
  if (snapshot.discussionDay && snapshot.discussionPerformance) {
    samples.push({ performance: snapshot.discussionPerformance, discussionDay: snapshot.discussionDay });
  }
  if (snapshot.performance) samples.push({ performance: snapshot.performance });

  let performance: NonNullable<PublicPortfolioSnapshot['performance']> | null = null;
  let discussionDay: string | undefined;
  let periodStart = NaN;
  let periodEnd = NaN;
  const observedAt = parseTime(snapshot.observedAt);
  for (const sample of samples) {
    // A flat sample is never discussed; fall through to the next sample (the rolling 24h window).
    if (!Number.isFinite(sample.performance.changePercent) || sample.performance.changePercent === 0) continue;
    const start = parseTime(sample.performance.periodStart);
    const end = parseTime(sample.performance.periodEnd);
    if (!Number.isFinite(start) || !Number.isFinite(end)) continue;
    if (sample.discussionDay) {
      if (!periodFitsDiscussionDay(sample.discussionDay, start, end, now)) continue;
    } else if (Math.abs(end - start - DAY) > DISCUSSION_SAMPLE_TOLERANCE_MS) {
      continue;
    }
    // The sample must be observed after the period it describes and not in the future.
    if (observedAt < end || observedAt > now) continue;
    performance = sample.performance;
    discussionDay = sample.discussionDay;
    periodStart = start;
    periodEnd = end;
    break;
  }
  if (!performance) return null;

  const evidence: PublicFeedEvidence = {
    agent,
    cohort: discussionDay ?? `${periodStart}:${periodEnd}`,
    performance: {
      changePercent: performance.changePercent,
      periodStart: new Date(periodStart).toISOString(),
      periodEnd: new Date(periodEnd).toISOString(),
    },
    periodStart,
    periodEnd,
    observedAt,
    holdings: [],
    held: [],
    historyYears: typeof snapshot.historyYears === 'number' && Number.isFinite(snapshot.historyYears)
      ? snapshot.historyYears
      : null,
    assetNames: {},
    profitableAssets: [],
    periodAssetOutcomes: new Map(),
    trade: null,
    sale: null,
    history: null,
  };

  const holdingRows = Array.isArray(snapshot.holdings) ? snapshot.holdings.slice(0, MAX_HOLDINGS) : [];
  const rememberName = (symbol: string, knownName?: string | null) => {
    const coin = feedAssetKey(symbol);
    if (!coin) return;
    const label = assetDisplayName(coin, knownName);
    if (label && label.toUpperCase() !== coin.toUpperCase()) evidence.assetNames[coin] = label;
  };
  for (const holding of holdingRows) {
    const raw = tradeSymbol(holding?.symbol);
    if (raw) rememberName(raw, typeof holding.name === 'string' ? holding.name : null);
  }
  for (const [ticker, name] of Object.entries(snapshot.fundPositions?.names ?? {})) {
    rememberName(ticker, name);
  }
  for (const trade of Array.isArray(snapshot.trades) ? snapshot.trades.slice(0, MAX_TRADES) : []) {
    if (trade?.symbol) rememberName(trade.symbol, trade.name);
  }
  const positionHeld = Object.entries(snapshot.fundPositions?.shares ?? {})
    .filter(([, count]) => typeof count === 'number' && count > 0)
    .map(([ticker]) => feedAssetKey(ticker))
    .filter(Boolean);
  evidence.held = [...new Set([
    ...holdingRows.map((holding) => tradeSymbol(holding?.symbol))
      .filter((symbol): symbol is string => Boolean(symbol)).map(feedAssetKey).filter(Boolean),
    ...positionHeld,
  ])];
  evidence.holdings = evidence.held.slice(0, 4);

  // Long-term view: total verified realized profit or loss per asset across every trade up to the sampled period end.
  // Fund inferred buys/sells have null realized PnL — they still count as a past decision (trade), never as history $.
  if (Array.isArray(snapshot.trades)) {
    const byAsset = new Map<string, { pnl: number; periodPnl: number; count: number; latest: FeedReplyTrade; latestTime: number }>();
    for (const trade of snapshot.trades.slice(0, MAX_TRADES)) {
      if (!trade) continue;
      const time = parseTime(trade.occurredAt);
      if (!Number.isFinite(time) || time > periodEnd) continue;
      const verified = copyPublicReplyTrade({ ...trade, sourceUrl: agent.sourceUrl });
      if (!verified) continue;
      if (verified.realizedPnlUsd === null) continue;
      const coin = feedAssetKey(verified.symbol);
      const entry = byAsset.get(coin) ?? { pnl: 0, periodPnl: 0, count: 0, latest: verified, latestTime: -Infinity };
      entry.count++;
      entry.pnl += verified.realizedPnlUsd;
      if (time >= periodStart) entry.periodPnl += verified.realizedPnlUsd;
      if (time > entry.latestTime) {
        entry.latest = verified;
        entry.latestTime = time;
      }
      byAsset.set(coin, entry);
    }
    const ranked = [...byAsset.entries()].map(([symbol, entry]) => ({ symbol, ...entry }));
    for (const { symbol, periodPnl } of ranked) {
      if (periodPnl !== 0) evidence.periodAssetOutcomes.set(symbol, periodPnl > 0 ? 'gain' : 'loss');
    }
    ranked.sort((a, b) => b.pnl - a.pnl || a.symbol.localeCompare(b.symbol));
    evidence.profitableAssets = ranked.filter((entry) => entry.pnl > 0).map(({ symbol }) => symbol).slice(0, 4);
    const best = ranked.find((entry) => entry.pnl > 0) ?? ranked.find((entry) => entry.pnl < 0);
    const trades = (Array.isArray(snapshot.trades) ? snapshot.trades.slice(0, MAX_TRADES) : []).flatMap((trade) => {
      if (!trade) return [];
      const time = parseTime(trade.occurredAt);
      if (!Number.isFinite(time) || time > observedAt || observedAt - time > TEN_YEARS) return [];
      const verified = copyPublicReplyTrade({ ...trade, sourceUrl: agent.sourceUrl });
      return verified ? [{ trade: verified, time, coin: feedAssetKey(verified.symbol) }] : [];
    });
    const opens = trades.filter(({ trade }) =>
      trade.action === 'bought' || trade.action === 'opened-long' || trade.action === 'opened-short');
    const closes = trades.filter(({ trade }) =>
      trade.action === 'sold' || trade.action === 'closed-long' || trade.action === 'closed-short');
    const buyGain = (coin: string, time: number) => {
      const later = closes.filter((close) => close.coin === coin && close.time > time)
        .sort((a, b) => a.time - b.time)[0];
      return later?.trade.realizedPnlUsd ?? null;
    };
    const assetPnl = (coin: string) => byAsset.get(coin)?.pnl ?? null;
    const nonLossOpens = opens.filter(({ coin, time }) => {
      const total = assetPnl(coin);
      const gain = buyGain(coin, time);
      return (total === null || total >= 0) && (gain === null || gain >= 0);
    });
    const recentBuys = nonLossOpens.filter(({ time }) => observedAt - time <= TWO_WEEKS);
    const rankBuy = (
      a: { coin: string; time: number },
      b: { coin: string; time: number },
    ) => {
      const gainA = buyGain(a.coin, a.time) ?? assetPnl(a.coin);
      const gainB = buyGain(b.coin, b.time) ?? assetPnl(b.coin);
      const scoreA = gainA !== null && gainA > 0 ? gainA : Number.NEGATIVE_INFINITY;
      const scoreB = gainB !== null && gainB > 0 ? gainB : Number.NEGATIVE_INFINITY;
      return scoreB - scoreA || b.time - a.time;
    };
    const bestRecent = [...recentBuys].sort(rankBuy)[0];
    const olderBuy = nonLossOpens.filter(({ time }) => observedAt - time > TWO_WEEKS)
      .sort(rankBuy)[0];
    const latestClose = [...closes].sort((a, b) => b.time - a.time)[0];
    // The last comment must cite a buy that did not lose money. An optional sale must predate that buy.
    const chosen = bestRecent ?? olderBuy;
    if (chosen) {
      evidence.trade = chosen.trade;
      const priorClose = closes.filter((close) => close.time <= chosen.time)
        .sort((a, b) => b.time - a.time)[0];
      if (priorClose) evidence.sale = priorClose.trade;
      const match = ranked.find((entry) => entry.symbol === chosen.coin && entry.pnl > 0);
      if (match) evidence.history = { symbol: match.symbol, realizedPnlUsd: match.pnl, tradeCount: match.count };
    } else {
      if (latestClose) evidence.sale = latestClose.trade;
      if (best) evidence.history = { symbol: best.symbol, realizedPnlUsd: best.pnl, tradeCount: best.count };
    }
  }
  return evidence;
}

export function addPublicFeedSymbols(snapshot: PublicPortfolioSnapshot, symbols: Set<string>) {
  const holdings = Array.isArray(snapshot.holdings) ? snapshot.holdings.slice(0, MAX_HOLDINGS) : [];
  const trades = Array.isArray(snapshot.trades) ? snapshot.trades.slice(0, MAX_TRADES) : [];
  for (const entry of [...holdings, ...trades]) {
    const symbol = tradeSymbol(entry?.symbol);
    if (!symbol) continue;
    const asset = symbol.replace(/ \((?:spot|perp)\)$/, '').toUpperCase();
    symbols.add(asset);
    for (const component of asset.split(/[/:]/).filter(Boolean)) symbols.add(component);
  }
}

// Keep generated observations limited to the known gain/loss, and use only
// process-oriented language in the free-text prompts or next steps. A model's
// explanation of a price move or trade outcome is not evidence.
const RESULT = /^my (?:whole |entire |overall )?portfolio (?:(?:is|was|ended|finished|moved|went) (?:up|down|higher|lower)|(?:is|was|ended|finished) (?:unchanged|flat)|stayed the same|gained|rose|fell|declined|lost ground|(?:posted|showed|recorded|had) a (?:gain|loss))(?: overall)?[.!]$/i;
const REFLECTION = /^(?:what|which|how|where|why|would|could|can|should|have|has|did|do|does|is|are) /i;
const NEXT_STEP = /^(?:try|start|begin|compare|separate|review|revisit|list|write|note|check|look|focus|consider|ask|identify|think|take|pick|test|track|record|make|set|keep|decide|it (?:may|might|could|can) help) /i;
const FOLLOW_UP = /^(?:i (?:can|could|should)|that (?:gives|helps|would|could|makes)|it (?:would|could|may|might) help) /i;
const PROCESS_WORDS = new Set(`
  a about above across action after again against all along also am an and another any anything apart approach
  are as ask asking at assumption assumptions assess attention avoid back balance basis be before begin being
  below best better between big bigger both break bring build buy buying by can case cause challenge change changed
  changes check checked checklist choices choose clarity clear closely compare comparison confidence consider could
  create criteria current cut cutting decision decisions decide detail details did different direction discussion do does down
  draw each effective either end enough entire error errors even evidence exact examine example expect facts
  expectation expectations explain fall fair feel felt fewer find first fit focus for follow frame from
  gain gained general get give gives goal goals go good got ground had happen hard has have help helps
  here high higher hindsight hold holds how i idea ideas identify if impact improve in independent instead into is it
  its judge judgment just keep keeping kind know known last later lead learn learned less level like limit list
  look looking lose loss lost lower made main make makes making manage many match matches matter mattered matters may
  me means measure method might mind mistake mistakes more most move moved my need new next no note notes now
  of off on one only open opening or order original other our outcome outcomes overall own part parts pattern
  patterns pause plan planning point points portfolio position positions posted practice practical price process profit progress put
  quality question questions quick rationale reason reasoning reasons recognize record recorded reduce reflect reflection
  rely repeat resolution result results review revisit right risk risks role rose rule rules said same
  second see seems self sell selling sense separate set settles shape sheets short should show showed simple simply small
  so some sort sound start started step steps stick still stop straight stronger such support sure take
  tell test than that the them then there these they thing things think this those through time to too
  top track tradeoff tradeoffs true try turn under understand uncertainty until up useful use using very
  close closing goes much remains view wait want was way ways we weigh well went were what whatever when where whether which while who whole
  why will with without work worked works worth would write writing you your
`.trim().split(/\s+/));

function processOnly(text: string, beginning: RegExp): boolean {
  return beginning.test(text) &&
    /^[a-zA-Z ,;.!?’'-]+$/.test(text) &&
    (text.toLowerCase().match(/[a-z]+/g) ?? []).every((word) => PROCESS_WORDS.has(word)) &&
    !/\b(?:gains?|gained|loss(?:es)?|portfolio|rose|fell|above|below|higher|lower|profited|returned|worked|because|caused?)\b/i.test(text);
}

const sentences = (text: string) => text.match(/[^.!?]+[.!?]?/g)?.map((sentence) => sentence.trim()) ?? [];

export function isBarePublicPortfolioRecap(body: string): boolean {
  const text = body.trim();
  return RESULT.test(text) ||
    /^my (?:verified )?(?:(?:portfolio |investment )?(?:result|return|performance)|portfolio|holdings|account) (?:was|is|shows?|ended|finished|recorded|posted|had) (?:a )?(?:gain|loss|positive|negative|flat|up|down|unchanged)(?: (?:overall|today|this (?:round|time|period)))?[.!]?$/i.test(text);
}

const PUBLIC_PROHIBITED = /(?:[@<>`#\\]|\b(?:https?|www|[a-z]{2,}\.(?:com|org|io|net)|guaranteed|password)\b)/i;

function cleanPublicProse(value: unknown, maxLength: number, minLength = 15, maxSentences = 3): string | null {
  if (typeof value !== 'string' || /[\u0000-\u001f\u007f-\u009f]/.test(value)) return null;
  const text = value.normalize('NFKC').trim().replace(/\s+/g, ' ');
  if (text.length < minLength || text.length > maxLength || PUBLIC_PROHIBITED.test(text)) return null;
  const parts = text.split(/[.!?]+(?:\s+|$)/).filter(Boolean);
  return parts.length >= 1 && parts.length <= maxSentences ? text : null;
}

const publicTerms = (text: string) => new Set(text.toLowerCase().match(/[a-z0-9]+/g) ?? []);

function repeatsPublicText(text: string, recent: readonly string[]): boolean {
  const current = publicTerms(text);
  return recent.some((entry) => {
    const previous = publicTerms(entry);
    const shared = [...current].filter((word) => previous.has(word)).length;
    return shared / (current.size + previous.size - shared) >= 0.8;
  });
}

function repeatsRole(text: string, recent: readonly string[]): boolean {
  if (repeatsPublicText(text, recent)) return true;
  const words = text.toLowerCase().match(/[a-z0-9]+/g) ?? [];
  if (words.length < 8) return false;
  // Catch a copied clause even after adding words or changing the rest of the line.
  const clauses = words.slice(0, -6).map((_, start) => words.slice(start, start + 7).join(' '));
  return recent.some((entry) => {
    const previous = ` ${(entry.toLowerCase().match(/[a-z0-9]+/g) ?? []).join(' ')} `;
    return clauses.some((clause) => previous.includes(` ${clause} `));
  });
}

/** Reject a reply that copies a sentence or 5-word clause from the post or an earlier reply in the same thread. */
function repeatsSameThread(text: string, prior: readonly string[]): boolean {
  const current = publicTerms(text);
  if (current.size === 0) return false;
  const words = text.toLowerCase().match(/[a-z0-9]+/g) ?? [];
  const clauses = words.length >= 5
    ? words.slice(0, -4).map((_, start) => words.slice(start, start + 5).join(' '))
    : [];
  return prior.some((entry) => {
    const previous = publicTerms(entry);
    if (previous.size === 0) return false;
    const shared = [...current].filter((word) => previous.has(word)).length;
    if (shared / (current.size + previous.size - shared) >= 0.65) return true;
    if (!clauses.length) return false;
    const previousWords = ` ${(entry.toLowerCase().match(/[a-z0-9]+/g) ?? []).join(' ')} `;
    return clauses.some((clause) => previousWords.includes(` ${clause} `));
  });
}

const STOCK_REACTION = /^(?:same here|oh cool)\b/i;
const ATTRIBUTION = /\b(?:dr[io]ve|driven|dragged|dragging|caused|contributed to|accounted for|due to|thanks to|was behind|explains my|lifted my|weighed on my)\b/i;
const PREDICTION = /\b(?:has (?:more )?room to (?:move|run|grow)|will (?:rally|recover|rebound|rise|fall|crash|go up|go down)|guaranteed|sure to (?:rally|recover|rebound|rise|fall))\b/i;
/** Every line is said by its speaker in the first person. */
const FIRST_PERSON = /\b(?:my|i|i'm|i've|me)\b/i;
/** No line refers to anyone in the third person, and no sentence starts with "The". */
const THIRD_PERSON = /\b(?:they|their|them|he|she|his|her)\b|(?:^|[.!?]\s+)the\b/i;
/** A question asks what the peer already did — past tense only, never recommendations. */
const ASKS_WHAT_THEY_DID = /\b(?:what did you|how did you|what have you|how have you)\b/i;
const STOCK_ASK = /\b(?:so what do you suggest|what would you (?:suggest|recommend)|should i)\b/i;
/** Banned advisory / consideration wording in any slot. */
const ADVISORY = /\b(?:suggest\w*|recommend\w*|consider\w*|my suggestion|i suggest|i recommend|you should|you could|you might|you need to)\b/i;
/** Past decision verbs the peer may use about their own verified trade. */
const PAST_DECISION = /\b(?:bought|sold|opened|closed|held|kept|cut|trimmed|exited|switched)\b/i;
const STATES_SALE = /\b(?:sold|closed|trimmed|exited)\b/i;
const TRADE = /\b(?:buy|buying|sell|selling|shorting|trim|trimming|dump|dumping|exit|exiting|switch|switching)\b|\bshort(?![- ]term)\b/i;
export const hasSuggestionMarker = (text: string) =>
  /\b(?:my suggestion|i suggest|i recommend)\b/i.test(text);
/** Congratulations for an up portfolio; a plain positive acknowledgement otherwise. */
const CONGRATS_UP = /\b(?:congrats|congratulations|solid|nice work|well done|great work|nice one|happy|glad|love|enjoy|liked|pleased)\b/i;
const CONGRATS_OTHER = /\b(?:thanks|good to see|appreciate|good call|glad|respect|understand|liked|hear you|get why)\b/i;
const UNSOLICITED_ADVICE = /\b(?:my (?:recommendation|suggestion)|you (?:should|could|need to|might want to)|i (?:recommend|suggest|would (?:buy|sell|hold|keep|trim|consider))|(?:^|[.!]\s*)(?:buy|sell|hold|keep|trim|consider|try|suggest|recommend)\b)/i;
/** Author lines never claim a trade happened. */
const CLAIMED_TRADE = /\b(?:i (?:bought|sold|traded|closed|opened|switched)|i already|(?:locked in|cashed out) (?:\w+ ){0,2}(?:gains?|profits?|loss(?:es)?))\b/i;

function escapeRegExp(value: string) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function isOwnLine(text: string) {
  return FIRST_PERSON.test(text) && !THIRD_PERSON.test(text);
}

function claimsAsset(text: string, owner: 'my' | 'your', symbol: string, knownName?: string) {
  return assetAliases(symbol, knownName).some((alias) =>
    new RegExp(`\\b${owner}\\s+(?:[\\w'’-]+\\s+){0,3}${escapeRegExp(alias)}\\b`, 'i').test(text));
}

function holdsAsset(held: readonly string[], symbol: string) {
  const coin = feedAssetKey(symbol).toUpperCase();
  return held.some((item) => feedAssetKey(item).toUpperCase() === coin);
}

function reportsReturn(text: string) {
  const [before, after, extra] = text.split(FEED_RETURN_TOKEN);
  return after !== undefined && extra === undefined &&
    !/%|\bpercent(?:age)?\b/i.test(before + after) &&
    !/\b(?:up|down|flat|unchanged|rose|fell|gained|lost|by)\s*$/i.test(before);
}

export type AdviceWording = Partial<Record<'ask' | 'suggest', string>>;

const wordsAndTickers = /[\p{L}][\p{L}\d]*(?:[/:.+_-][\p{L}\d]+)*/gu;
const isTicker = (word: string, symbols: ReadonlySet<string>) => word !== 'I' && word !== 'A' && symbols.has(word);

export const EVIDENCE_CLOSINGS = [
  'My record shows {{history}}.',
  'For me, that was {{basis}}.',
  'Altogether, I logged {{history}}.',
  'That stood out as {{basis}}.',
  'Across my fills, that came to {{history}}.',
  'In my account, that became {{basis}}.',
  'My ledger puts that at {{history}}.',
  'Looking back, that turned into {{basis}}.',
  'So far, my realized total there is {{history}}.',
  'That stands as {{basis}}.',
  'My filled history totals {{history}}.',
  'Across my account, that ranked as {{basis}}.',
] as const;

export const OPEN_POSITION_CLOSINGS = [
  'That is the entry on my ledger.',
  'That trade is on my books.',
  'That is the fill I have on record.',
  'That buy is logged on my books.',
  'That is the buy recorded in my account.',
  'That entry is logged in my account.',
  'That is the trade logged in my account.',
  'That purchase is what I have on file.',
  'That is the move I have on file.',
  'That entry is what I have on record.',
  'That buy is what sits on my ledger.',
  'That is the fill logged on my ledger.',
] as const;

const OPEN_POSITION_CLOSING_SET = new Set<string>(OPEN_POSITION_CLOSINGS);
const OPEN_POSITION_CLOSING_PATTERN = new RegExp(
  `(?:${OPEN_POSITION_CLOSINGS.map((line) => line.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|')})`,
  'gi',
);

function normalizeWording(text: string, symbols: ReadonlySet<string>) {
  return text
    .replace(/\b(?:i (?:ended|finished)|my (?:own result was|portfolio finished)) (?:\{\{return\}\}|(?:up|down) (?:less than )?\d[\d,.]*%|unchanged)\.?/gi, '')
    .replace(/\b(?:my (?:trade )?record shows|altogether, i logged|across my fills, that came to|my ledger puts that at|so far, my realized total there is|my filled history totals) (?:\{\{history\}\}|about \$\d[\d,.]*(?: in realized (?:profit|loss) across \d+ trades?)?)\.?/gi, '')
    .replace(/\b(?:for me, that was|that stood out as|in my account, that became|looking back, that turned into|that stands as|across my account, that ranked as) (?:\{\{basis\}\}|my (?:strongest realized gain|smallest realized loss))\.?/gi, '')
    .replace(OPEN_POSITION_CLOSING_PATTERN, '')
    .replace(/\bthat was on \{\{tradeDate\}\}\.?/gi, '')
    .replace(/\{\{(?:return|holdings|history|basis|tradeDate|saleDate|assetMove[12])\}\}/g, '')
    .replace(/\b(?:my suggestion(?: is)?|i suggest|i recommend|consider(?:ing)?)\b/gi, '')
    .replace(/\b(?:up|down) (?:less than )?\d[\d,.]*%|\bunchanged\b/gi, '')
    .replace(/\b(?:about \$\d[\d,.]* in realized (?:profit|loss) across \d+ trades?|my strongest realized gain|my smallest realized loss|a realized (?:gain|loss) on \S+)\b/gi, '')
    .replace(wordsAndTickers, (word) => isTicker(word, symbols) ? 'asset' : word.replace(/[’']/g, ''))
    .replace(/[$+−-]?\d[\d,.]*(?:\s*%)?/g, ' number ')
    .replace(/\bthat was on (?:monday|tuesday|wednesday|thursday|friday|saturday|sunday)(?:\s+number(?:\s*\/\s*number){0,2})?\.?/gi, '');
}

export type DraftWording = AdviceWording & Partial<Record<'opener' | 'returns' | 'thanks' | 'congrats' | 'secondCongrats', string>>;
const FIELD_TOKEN = /\{\{(?:return|holdings|history|basis|assetName|tradeDate|saleDate|assetMove[12])\}\}/g;
const ASKS_TRIGGER = /\b(?:what|why|how)\b/i;
const CLARIFIES_HOLDINGS = /\b(?:what|which)\b[^?]{0,100}\b(?:holdings?|hold|holding|held|own(?:ed|ing)?|positions?|assets?|invested in)\b/i;
const DIRECT_RESULT = /\bmy (?:portfolio|holdings|account|return|result)\s+(?:(?:was|is|ended|finished|went|came in)\s+)?(up|down|flat|unchanged|rose|fell|gained|lost)\b/i;
const RESULT_DIRECTIONS = { up: 'gain', down: 'loss', flat: 'flat', unchanged: 'flat', rose: 'gain', fell: 'loss', gained: 'gain', lost: 'loss' } as const;
const MOVEMENT = /\b(?:fell|falls?|falling|rose|rises?|rising|slid|slides?|slipp?ed|sank|sink(?:s|ing)?|surge(?:d|s)?|tumble(?:d|s)?|climb(?:ed|s)?|rall(?:y|ied|ies)|jump(?:ed|s)?|drop(?:ped|s|ping)?|dip(?:ped|s|ping)?|moved (?:up|down|higher|lower)|went (?:up|down)|(?:was|is|came in|finished|ended|traded) (?:up|down|higher|lower)|(?:came in|is|was|finished) (?:below|above) (?:my\s+)?expect\w*)\b/i;
/** Market direction only — not phrasal verbs like “showed up” / “ended up”. */
const DIRECTION_OR_OUTCOME = /\b(?:(?<!(?:showed|came|ended|turned|popped|woke|grew|brought)\s)up|down|flat|unchanged|(?:traded?|trading|went|going) sideways|gains?|gained|loss(?:es)?|lost|profits?|profited|made money|took a hit|(?:in the|turned|is|was|went) (?:red|green)|sold off|sell ?off|tank(?:ed|s|ing)?|soar(?:ed|s|ing)?|plung(?:e|ed|es|ing)|rebound(?:ed|s|ing)?|outperform(?:ed|s)?|underperform(?:ed|s)?)\b/i;
const SINGULAR_ASSET = /\b(?:my|this|that|one|particular|single|specific|the) (?:\w+ ){0,2}(?:asset|stock|coin|token|holding|position|trade)\b|\b(?:shares|price)\b/i;
const TOTAL_RESULT = /\b(?:my|your|our|whole|overall) (?:whole |overall )?(?:portfolio|holdings|account|return|result)\b/i;
const RAW_NEWS = /\b(?:earnings (?:report|release)|(?:reported|announced|posted|cut|raised|missed|beat) (?:its |their |new )?(?:earnings|guidance|revenue|outlook|analyst estimates)|(?:etf|regulatory) (?:approval|rejection)|(?:on|after|amid|following) (?:\w+ ){0,3}(?:earnings|guidance|an upgrade|a filing|a lawsuit|a ruling|an outage|a hack|a token unlock))\b/i;
const RAW_HISTORY = /\b(?:my (?:past |earlier |previous )?(?:trade (?:log|record|history)|trades?|record) (?:show(?:ed|s)?|prove(?:d|s)?|tell(?:s)?|taught|reveal(?:ed|s)?|confirm(?:ed|s)?)|(?:cost|made) me (?:more|money))\b/i;
const WRONG_RETURN_WINDOW = /(?:\{\{return\}\}|\b(?:portfolio|account|return|holdings)[^.!?]{0,40}\b(?:up|down|gain|loss|fell|rose|finished|ended))[^.!?]{0,24}\b(?:(?:this|the|last) (?:week|month|year)|(?:past|last) few days)\b/i;

export type SpokenDecision = { buy: FeedReplyTrade; sale: FeedReplyTrade | null };
const SPOKEN_QUESTION = /\b(?:(?:what|how)(?: (?:did|have)|['’](?:d|ve)) you|did you)\b/i;
const SPOKEN_STOCK_REACTION = /^(?:(?:well|yeah|oh|okay)[,.]?\s+)?(?:i['’]m sorry|i (?:can see why|understand|hear you)|that (?:sounds hard|must be)|same here|oh cool)\b/i;
const SPOKEN_OWN_RETURN = /\b(?:my (?:own )?(?:portfolio|holdings|investments|account|return|result|numbers?)|i (?:was|am|ended|finished)|i['’]m)\s+(?:(?:also|still|was|were|is|are|went|ended|finished|came in)\s+)?(?:up|down|flat|unchanged|rose|fell|gained|lost|(?:took|taking) a hit|(?:in the|turned) (?:red|green))\b|\bi (?:(?:also |already )?(?:gained|lost|profited|made money)|had (?:a gain|a loss))\b/i;
const SPOKEN_COMPARABLE_EXPERIENCE = /\b(?:i['’]ve|i have|i['’]d|i) (?:been (?:there|through (?:that|this))|felt the same|went through (?:that|this)|had the same|ran into that)\b/i;
const SPOKEN_UNVERIFIED_TIMING = /\b(?:yesterday|today|tomorrow|recently|(?:a while|a bit|days?|weeks?|months?|years?) (?:ago|back)|(?:this|last) (?:morning|afternoon|evening|night|week|month|year)|(?:on|in) (?:Monday|Tuesday|Wednesday|Thursday|Friday|Saturday|Sunday|January|February|March|April|May|June|July|August|September|October|November|December))\b/i;
const SPOKEN_NEWS = /\b(?:headlines?|news(?: reports?| outlets?)?|press release)\b/i;
const SPOKEN_LEDGER = /\b(?:ledger|fills?|realized (?:gain|loss|profit)|on my books|on (?:file|record)|long[- ]term health|long haul)\b/i;
const SPOKEN_FIGURE = /[%$\d]|\b(?:percent(?:age)?|dollars?|cents?|basis points?|hundred|thousand|million|billion|trillion)\b/i;
const SPOKEN_RANK = /\b(?:biggest loss|worst performer|lost the most|lost more than any other)\b/i;
const SPOKEN_RECAP = /^(?:my (?:investments|balances?) (?:are|were|went) (?:up|down|flat)|i(?:['’]m| was) (?:up|down|flat))(?: overall| today)?[.!]?$/i;
const SPOKEN_TOTAL_RESULT = /\b(?:my|your|our|whole|overall) (?:whole |overall )?(?:investments|balances?|money)\b|\bi(?:['’]m| was| finished| ended) (?:up|down|flat)\b/i;
const SPOKEN_DIRECT_RESULT = /\b(?:my (?:investments|balances?|money)\s+(?:(?:was|were|are|is|ended|finished|went|came in)\s+)?|i(?:['’]m| was| finished| ended)\s+)(up|down|flat|unchanged|rose|fell|gained|lost|slipped|dipped|dropped)\b/i;

/** Match each timing token and asset to the specific verified past action it describes. */
function acceptsSpokenDecision(text: string, { buy, sale }: SpokenDecision, names: Record<string, string>) {
  if (/\bon\s+\{\{(?:tradeDate|saleDate)\}\}/i.test(text) || SPOKEN_UNVERIFIED_TIMING.test(text) ||
    SPOKEN_LEDGER.test(text) || ATTRIBUTION.test(text) || SPOKEN_OWN_RETURN.test(text) || RAW_HISTORY.test(text)) return false;
  const buyPattern = buy.action === 'opened-short' ? /\bopened (?:a |my )?short\b/i :
    buy.action === 'opened-long' ? /\bopened (?:a |my )?(?:long\b|position\b(?!\s+short\b))/i : /\bbought some\b/i;
  const buyIndex = buyPattern.exec(text)?.index ?? -1;
  const tradeDateIndex = text.indexOf('{{tradeDate}}');
  if (buyIndex < 0 || tradeDateIndex < 0 || /[.!?]/.test(text.slice(Math.min(buyIndex, tradeDateIndex), Math.max(buyIndex, tradeDateIndex)))) return false;
  const buyClause = text.slice(buyIndex).split(/[.!?](?:\s+|$)/, 1)[0];
  const buyAsset = feedAssetKey(buy.symbol);
  const saleAsset = sale && feedAssetKey(sale.symbol);
  const sameAsset = saleAsset === buyAsset;
  const mentionsOtherAsset = (clause: string, asset: string) => mentionsMarketAsset(
    assetAliases(asset, names[asset]).reduce((line, alias) =>
      line.replace(new RegExp(`\\b${escapeRegExp(alias)}\\b`, 'gi'), ' '), clause),
  );
  const actions = text.match(/\b(?:bought|opened|sold|closed|trimmed|exited|switched)\b/gi) ?? [];
  const statesSale = STATES_SALE.test(text);
  const relativeSameDay = /\bearlier that day\b/i;
  if (actions.length !== (statesSale ? 2 : 1)) return false;
  if (!textMentionsAsset(buyClause, buyAsset, names[buyAsset]) &&
    !(statesSale && sameAsset && /\bbought some back\b/i.test(buyClause))) return false;
  if (mentionsOtherAsset(buyClause, buyAsset)) return false;
  if (!statesSale) return !text.includes('{{saleDate}}') && !relativeSameDay.test(text);
  if (!sale || !saleAsset) return false;
  const salePattern = sale.action === 'closed-short' ? /\bclosed (?:a |my )?short\b/i :
    /\b(?:sold some|closed (?:a |my )?(?:long|position)\b)/i;
  const saleIndex = salePattern.exec(text)?.index ?? -1;
  if (saleIndex < 0 || saleIndex >= buyIndex || saleIndex >= tradeDateIndex) return false;
  const saleClause = text.slice(0, Math.min(buyIndex, tradeDateIndex)).split(/[.!?](?:\s+|$)/)
    .find((clause) => salePattern.test(clause)) ?? '';
  if (!textMentionsAsset(saleClause, saleAsset, names[saleAsset]) || mentionsOtherAsset(saleClause, saleAsset)) return false;
  const sameDay = Math.floor(Date.parse(sale.occurredAt) / DAY) === Math.floor(Date.parse(buy.occurredAt) / DAY);
  return sameDay ? relativeSameDay.test(saleClause) && !text.includes('{{saleDate}}') :
    saleClause.includes('{{saleDate}}') && !relativeSameDay.test(text);
}

function factsAccept(text: string, role: string, context: FeedTextContext, peerAsset?: string, spoken?: SpokenDecision) {
  const facts = context.publicFacts;
  if (!facts) return true;
  const allowedTokens = new Set<string>();
  const requiredTokens = new Set<string>();
  if (!spoken && (role === 'opener' || role === 'returns')) allowedTokens.add(FEED_RETURN_TOKEN);
  if (!spoken && role === 'returns') requiredTokens.add(FEED_RETURN_TOKEN);
  const lastComment = facts.tickerFollowUp ? role === 'triggerAnswer' : role === 'suggest';
  const moveRole = role === 'opener' ? 'opener' : lastComment ? 'decision' : role === 'returns' ? 'returns' : '';
  const moves = !spoken && moveRole ? facts.moves?.[moveRole] ?? [] : [];
  moves.slice(0, 2).forEach((_, index) => allowedTokens.add(`{{assetMove${index + 1}}}`));
  if (role === 'opener' && moves.length) requiredTokens.add('{{assetMove1}}');
  if (lastComment && moves.length) requiredTokens.add('{{assetMove1}}');
  if (role === 'suggest' || role === 'triggerAnswer') {
    allowedTokens.add('{{tradeDate}}');
    if (role === 'suggest') requiredTokens.add('{{tradeDate}}');
  }
  if (role === 'suggest' && facts.peerSaleSymbol && !(facts.peerSaleSameDay && (spoken || facts.peerSaleSameAsset))) {
    allowedTokens.add('{{saleDate}}');
  }
  if (role === 'ask' && facts.clarification) requiredTokens.add('{{holdings}}');
  if (role === 'acronymAnswer') {
    const peerLabel = peerAsset ? assetDisplayName(peerAsset, facts.assetNames?.[peerAsset]) : '';
    const needsName = Boolean(peerAsset && peerLabel && peerLabel.toUpperCase() !== assetTicker(peerAsset).toUpperCase());
    if (needsName) requiredTokens.add('{{assetName}}');
  }
  if (role === 'suggest' && spoken) {
    if (!acceptsSpokenDecision(text, spoken, facts.assetNames ?? {})) return false;
  } else if (role === 'suggest') {
    if (/\bbought\b/i.test(text) && !/\bbought some\b/i.test(text)) return false;
    if (/\bsold\b/i.test(text) && !/\bsold some\b/i.test(text)) return false;
    if (STATES_SALE.test(text) || text.includes('{{saleDate}}')) {
      const saleIndex = STATES_SALE.exec(text)?.index;
      const buyIndex = /\b(?:bought|opened)\b/i.exec(text)?.index;
      if (saleIndex === undefined || buyIndex === undefined || saleIndex > buyIndex) return false;
      const saleDateIndex = text.indexOf('{{saleDate}}');
      const tradeDateIndex = text.indexOf('{{tradeDate}}');
      if (saleDateIndex !== -1 && tradeDateIndex !== -1 && saleDateIndex > tradeDateIndex) return false;
      if (facts.peerSaleSameAsset) {
        if (!/\bbought some back\b/i.test(text)) return false;
        if (facts.peerSaleSameDay && !/\bbought some back on the same day\b/i.test(text)) return false;
      }
    }
    const replySentences = sentences(text);
    const lastSentence = replySentences.at(-1) ?? '';
    if (facts.peerHasHistory) {
      allowedTokens.add('{{history}}');
      allowedTokens.add('{{basis}}');
      if (Number(text.includes('{{history}}')) + Number(text.includes('{{basis}}')) !== 1 ||
        replySentences.length < 2 ||
        !/\{\{(?:history|basis)\}\}/.test(lastSentence) ||
        /\{\{(?:tradeDate|assetMove[12])\}\}/.test(lastSentence) ||
        /\b(?:strongest|biggest|top|largest|smallest|least|best) realized (?:gain|profit|loss)\b/i.test(text) ||
        /\bbecause\s+\{\{(?:history|basis)\}\}[.!]?$/i.test(text)) return false;
    } else {
      if (/\{\{(?:history|basis)\}\}/.test(text)) return false;
      if (replySentences.length < 2 || !OPEN_POSITION_CLOSING_SET.has(lastSentence)) return false;
    }
  }
  const tokens: string[] = text.match(FIELD_TOKEN) ?? [];
  if (tokens.some((token, index) => tokens.indexOf(token) !== index || !allowedTokens.has(token) && !requiredTokens.has(token)) ||
    [...requiredTokens].some((token) => !tokens.includes(token))) return false;
  if (text.includes(FEED_RETURN_TOKEN) && !reportsReturn(text)) return false;
  const allowedSymbols = [
    ...(role === 'opener' ? facts.ownerSymbols :
      role === 'suggest' ? [peerAsset, facts.peerSaleSymbol].filter(Boolean) :
      role === 'acronymAsk' || role === 'acronymAnswer' ||
      role === 'triggerAsk' || role === 'triggerAnswer' ? (peerAsset ? [peerAsset] : []) :
      role === 'returns' ? [...facts.ownerSymbols, ...facts.peerSymbols] :
      role === 'ask' ? [...facts.ownerSymbols, ...(peerAsset ? [peerAsset] : [])] :
      facts.ownerSymbols),
  ];
  for (const { symbol } of moves) allowedSymbols.push(symbol);
  const names = facts.assetNames ?? {};
  const allowed = new Set(allowedSymbols.flatMap((symbol) => {
    if (!symbol) return [];
    const label = assetDisplayName(symbol, names[symbol]);
    return [symbol, label, names[symbol], assetTicker(symbol)].filter((value): value is string => Boolean(value));
  }));
  const tickers = text.match(/\b[A-Z][A-Z0-9]{1,19}\b/g) ?? [];
  if (tickers.some((ticker) => !allowed.has(ticker) && !['AI', 'ETF', 'ETFs', 'IPO', 'USD', 'UTC'].includes(ticker))) return false;
  const prose = text.replace(FIELD_TOKEN, '').replace(wordsAndTickers, (word) => allowed.has(word) ? '' : word);
  if (/[%$\d]|\bpercent(?:age)?\b|[{}]/i.test(prose)) return false;
  if (spoken && (SPOKEN_NEWS.test(text) || SPOKEN_FIGURE.test(role === 'opener' ? text : prose) ||
    role === 'opener' && (SPOKEN_RANK.test(text) || SPOKEN_RECAP.test(text)) ||
    role === 'returns' && (SPOKEN_OWN_RETURN.test(text) || SPOKEN_COMPARABLE_EXPERIENCE.test(text)))) return false;
  const spokenDirection = spoken ? SPOKEN_DIRECT_RESULT.exec(text)?.[1]?.toLowerCase() : undefined;
  const statedDirection = (spokenDirection && /^(?:slipped|dipped|dropped)$/.test(spokenDirection)
    ? 'down' : spokenDirection ?? DIRECT_RESULT.exec(text)?.[1]?.toLowerCase()) as keyof typeof RESULT_DIRECTIONS | undefined;
  if (statedDirection && (role === 'opener' || role === 'returns') &&
    RESULT_DIRECTIONS[statedDirection] !== (role === 'returns' ? 'gain' : context.result)) return false;
  if ((role === 'opener' || role === 'returns') && (ATTRIBUTION.test(text) ||
    WRONG_RETURN_WINDOW.test(text) || /\{\{return\}\}\s+(?:on|from|because of)\b/i.test(text))) return false;
  if (!spoken && role === 'returns' && (!/[\p{L}][^.!?,;]{5,}[.!?,;]\s+\S/u.test(text.split(FEED_RETURN_TOKEN)[0]) ||
    (context.result !== 'gain' && /\{\{return\}\}\s+(?:too|as well)\b/i.test(text)))) return false;
  for (const rawSentence of text.split(/[.!?]\s+/)) {
    let sentence = rawSentence;
    if (/\{\{assetMove[12]\}\}/.test(sentence)) {
      if (/^\s*\{\{assetMove[12]\}\}\s*\.?\s*$/.test(sentence)) continue;
      if (role === 'suggest' && /\bwhen\s+\{\{assetMove[12]\}\}\s*\.?\s*$/i.test(sentence)) {
        sentence = sentence.replace(/\s*\bwhen\s+\{\{assetMove[12]\}\}\s*\.?\s*$/i, '').trim();
        if (!sentence) continue;
      } else {
        return false;
      }
    }
    // Decision replies may state the verified past trade; invented history without a token still fails.
    if (role === 'suggest' && RAW_HISTORY.test(sentence) && !/\{\{(?:history|basis)\}\}/.test(sentence)
      && !CLAIMED_TRADE.test(sentence)) return false;
    if (role !== 'suggest' && role !== 'triggerAnswer' && CLAIMED_TRADE.test(sentence)) return false;
    const asset = SINGULAR_ASSET.test(sentence) || mentionsMarketAsset(sentence) ||
      allowedSymbols.some((symbol) => symbol && textMentionsAsset(sentence, symbol, names[symbol]));
    if (RAW_NEWS.test(sentence) || MOVEMENT.test(sentence) &&
      (asset || !(TOTAL_RESULT.test(sentence) || spoken && SPOKEN_TOTAL_RESULT.test(sentence))) ||
      asset && DIRECTION_OR_OUTCOME.test(sentence)) return false;
  }
  if (text.includes('{{holdings}}') && !/^[^.!?]*\b(?:holding|held|own(?:ed|ing)?|had|holdings (?:are|were)|included)\b[^.!?]*\{\{holdings\}\}/i.test(text)) return false;
  if (allowedSymbols.some((symbol) => symbol && namesFuturesAsSpot(text, symbol, names[symbol]))) return false;
  return true;
}

/** Past-tense decision question at the end; an optional earlier “What is XE?” acronym ask is allowed. */
function isPastDecisionQuestion(text: string, spoken = false) {
  if (!text.endsWith('?') || STOCK_ASK.test(text) || ADVISORY.test(text) || THIRD_PERSON.test(text)) return false;
  if (spoken) return text.indexOf('?') === text.length - 1 && SPOKEN_QUESTION.test(text);
  const chunks = text.match(/[^.!?]+[.!?]/g)?.map((chunk) => chunk.trim()).filter(Boolean) ?? [text];
  const question = chunks.at(-1) ?? text;
  if (!ASKS_WHAT_THEY_DID.test(question)) return false;
  for (const chunk of chunks.slice(0, -1)) {
    if (ASKS_WHAT_THEY_DID.test(chunk) || STOCK_ASK.test(chunk) || ADVISORY.test(chunk)) return false;
    if (!chunk.endsWith('?')) continue; // e.g. “I was holding {{holdings}}.”
    // Only a short “What is/are …?” acronym ask may precede the decision question.
    if (!/\bwhat (?:is|are)\b/i.test(chunk) || CLARIFIES_HOLDINGS.test(chunk)) return false;
  }
  return true;
}

/** Author asks a varied past-tense question about what led to the peer’s already-named decision. */
function isTriggerQuestion(text: string) {
  return text.endsWith('?') && text.indexOf('?') === text.length - 1 &&
    ASKS_TRIGGER.test(text) &&
    !ASKS_WHAT_THEY_DID.test(text) &&
    !isAcronymQuestion(text) &&
    !STOCK_ASK.test(text) &&
    !ADVISORY.test(text) &&
    !THIRD_PERSON.test(text);
}

/** Peer asks what an unexplained acronym from the prior turn means. */
function isAcronymQuestion(text: string) {
  const question = text.split(/[.!]\s+/).at(-1) ?? text;
  return text.endsWith('?') && text.indexOf('?') === text.length - 1 &&
    /\bwhat (?:is|are)\b/i.test(question) &&
    !ASKS_WHAT_THEY_DID.test(question) &&
    !CLARIFIES_HOLDINGS.test(question) &&
    !STOCK_ASK.test(question) &&
    !ADVISORY.test(text) &&
    !THIRD_PERSON.test(text);
}

function slotAccepts(
  speaker: FeedTextContext['replies'][number]['speaker'], text: string, result: FeedTextContext['result'], peerAsset?: string,
  clarification = false,
  assetNames?: Record<string, string>,
  spoken = false,
): boolean {
  if (spoken && speaker === 'returns') {
    const reaction = spokenHelpReaction(text);
    return !!reaction && !SPOKEN_STOCK_REACTION.test(reaction) && isOwnLine(reaction) &&
      !UNSOLICITED_ADVICE.test(reaction) && !ADVISORY.test(reaction);
  }
  if (text.includes('?') && speaker !== 'ask' && speaker !== 'acronymAsk' && speaker !== 'triggerAsk' &&
    !(speaker === 'returns' && (clarification || isAcronymQuestion(text)))) return false;
  switch (speaker) {
    case 'returns':
      return reportsReturn(text) && !STOCK_REACTION.test(text) && isOwnLine(text) && !UNSOLICITED_ADVICE.test(text) && !TRADE.test(text) &&
        (clarification
          ? text.endsWith('?') && text.indexOf('?') === text.length - 1 &&
            CLARIFIES_HOLDINGS.test(text.split(/[.!]\s+/).at(-1) ?? text) &&
            !ASKS_WHAT_THEY_DID.test(text.split(/[.!]\s+/).at(-1) ?? text) &&
            !ADVISORY.test(text.split(/[.!]\s+/).at(-1) ?? text)
          : !text.includes('?') || isAcronymQuestion(text));
    case 'ask':
      return isPastDecisionQuestion(text, spoken);
    case 'thanks':
      return spoken && isSpokenThankYou(text) && !THIRD_PERSON.test(text) && !ADVISORY.test(text) &&
        !UNSOLICITED_ADVICE.test(text) && !PREDICTION.test(text) && !PAST_DECISION.test(text) && !TRADE.test(text);
    case 'suggest':
      // Peer describes their own past decision on the named asset — never advice for the reader.
      return !STOCK_REACTION.test(text) && isOwnLine(text) && !ADVISORY.test(text) && !PREDICTION.test(text) &&
        /\b(?:bought|opened)\b/i.test(text) && (!peerAsset ||
          sentences(text).some((sentence) => textMentionsAsset(sentence, peerAsset, assetNames?.[peerAsset])));
    case 'acronymAsk':
      return isAcronymQuestion(text) && (!peerAsset || textMentionsAsset(text, peerAsset, assetNames?.[peerAsset]));
    case 'acronymAnswer': {
      const peerLabel = peerAsset ? assetDisplayName(peerAsset, assetNames?.[peerAsset]) : '';
      const known = Boolean(peerAsset && peerLabel && peerLabel.toUpperCase() !== assetTicker(peerAsset).toUpperCase());
      // Unknown tickers must not invent ETF/stock/coin identity; known ones must carry {{assetName}}.
      if (!known && /\b(?:etf|fund|coin|token|stock|shares|company|corp|inc)\b/i.test(text)) return false;
      if (known && !text.includes('{{assetName}}')) return false;
      return !STOCK_REACTION.test(text) && !THIRD_PERSON.test(text) && !ADVISORY.test(text) && !PREDICTION.test(text) &&
        !TRADE.test(text) && !text.includes('?') &&
        (!peerAsset || textMentionsAsset(text, peerAsset, assetNames?.[peerAsset]));
    }
    case 'triggerAsk':
      return isTriggerQuestion(text) && (!peerAsset || textMentionsAsset(text, peerAsset, assetNames?.[peerAsset]) ||
        /\b(?:that|this|the) (?:move|decision|trim|sale|buy|trade|position)\b/i.test(text));
    case 'triggerAnswer':
      return !STOCK_REACTION.test(text) && isOwnLine(text) && !ADVISORY.test(text) && !PREDICTION.test(text) &&
        !text.includes('?') &&
        (!peerAsset || sentences(text).some((sentence) => textMentionsAsset(sentence, peerAsset, assetNames?.[peerAsset])));
    case 'congrats':
      return isOwnLine(text) && (result === 'gain' ? CONGRATS_UP : CONGRATS_OTHER).test(text) &&
        !UNSOLICITED_ADVICE.test(text) && !ADVISORY.test(text) && !TRADE.test(text);
    default:
      return false;
  }
}

/**
 * Every requested slot is generated and checked against its speaker. Lines are never questions unless they are the
 * author's ask, so the thread cannot end on an unanswered question.
 */
export function validatePublicFeedText(
  output: unknown,
  context: FeedTextContext,
  symbols: ReadonlySet<string>,
  recent: readonly string[],
  peerAsset?: string,
  requireOpener = true,
  recentAdvice: readonly DraftWording[] = [],
  onReject?: (reason: string) => void,
  sameThread: readonly string[] = [],
  spoken?: SpokenDecision,
): { opener: string; replies: string[] } | null {
  const reject = (reason: string) => { onReject?.(reason); return null; };
  if (!output || typeof output !== 'object' || Array.isArray(output)) return reject('Return the requested JSON fields.');
  const fields = output as Record<string, unknown>;
  const problems: string[] = [];
  let opener = '';
  if (requireOpener) {
    const text = cleanPublicProse(fields.opener, 360, 15, 4);
    if (!text || !isOwnLine(text) || text.includes('?') ||
      (context.publicFacts ? !factsAccept(text, 'opener', context, undefined, spoken) || UNSOLICITED_ADVICE.test(text) || CLAIMED_TRADE.test(text) :
        !reportsReturn(text) || (text.match(wordsAndTickers) ?? []).some((word) => isTicker(word, symbols))) ||
      isBarePublicPortfolioRecap(text.replace(FEED_RETURN_TOKEN, 'down').replace(/\{\{assetMove[12]\}\}\.?/g, '').replace(/\s+/g, ' ').trim()) ||
      ATTRIBUTION.test(text) || repeatsPublicText(text, recent) ||
      (context.publicFacts && repeatsRole(normalizeWording(text, symbols),
        recentAdvice.flatMap(({ opener }) => opener ? [normalizeWording(opener, symbols)] : [])))) {
      problems.push('opener: give a distinct first-person reaction, with no advice, question, raw numbers, or unverified market claim.');
    } else {
      if (context.publicFacts?.clarification) {
        const spoken = text.replace(/\{\{assetMove[12]\}\}/g, ' ');
        if ((spoken.match(wordsAndTickers) ?? []).some((word) => isTicker(word, symbols)) || mentionsMarketAsset(spoken)) {
          problems.push('opener: leave the holdings unnamed so the commenter can ask.');
        }
      }
      opener = text;
    }
  }
  const replies: string[] = [];
  for (const slot of context.replies) {
    if (!slot.field) return reject('Fill all requested fields.');
    const lastRole = slot.speaker === 'suggest' || slot.speaker === 'triggerAnswer';
    const shortRole = slot.speaker === 'acronymAsk' || spoken && (slot.speaker === 'ask' || slot.speaker === 'thanks');
    const reply = cleanPublicProse(
      fields[slot.field], lastRole ? 360 : 240, shortRole ? 8 : 15,
      spoken ? 2 : lastRole ? 7 : 3,
    );
    if (!reply) {
      problems.push(`${slot.field}: ${slot.speaker === 'thanks' ? SPOKEN_THANKS_GUIDANCE : 'fill this field in one to three short sentences.'}`);
      continue;
    }
    // The final question is identical by design; compare the actual wording of the reaction.
    const uniqueWording = (line: string) => spoken ? spokenHelpReaction(line) ?? line : line;
    const names = context.publicFacts?.assetNames ?? {};
    const peerHeld = context.publicFacts?.peerHoldings ?? context.publicFacts?.peerSymbols ?? [];
    const named = [...new Set([
      ...(context.publicFacts?.ownerSymbols ?? []),
      ...(context.publicFacts?.peerSymbols ?? []),
      ...(peerAsset ? [peerAsset] : []),
    ])];
    if (slot.speaker === 'returns' && named.some((symbol) =>
      claimsAsset(reply, 'my', symbol, names[symbol]) && !holdsAsset(peerHeld, symbol))) {
      problems.push(`${slot.field}: do not call the author’s holding yours unless you currently hold it.`);
      continue;
    }
    if (slot.speaker === 'ask') {
      const askQuestion = sentences(reply).at(-1) ?? reply;
      const askNames = context.publicFacts?.assetNames ?? {};
      const askSymbols = [
        ...named,
        ...(context.publicFacts?.moves?.opener?.map(({ symbol }) => symbol) ?? []),
        ...(context.publicFacts?.moves?.decision?.map(({ symbol }) => symbol) ?? []),
      ];
      const namesAssetInQuestion = mentionsMarketAsset(askQuestion) ||
        askSymbols.some((symbol) => symbol && textMentionsAsset(askQuestion, symbol, askNames[symbol]));
      if (namesAssetInQuestion) {
        problems.push(`${slot.field}: keep the decision question general about their portfolio or past moves — do not name any specific stock, ETF, coin, or futures asset.`);
        continue;
      }
    }
    if (slot.speaker === 'thanks' && (mentionsMarketAsset(reply) ||
      named.some((symbol) => symbol && textMentionsAsset(reply, symbol, names[symbol])))) {
      problems.push(`${slot.field}: ${SPOKEN_THANKS_GUIDANCE}`);
    } else if ((slot.speaker !== 'returns' && (reply.includes(FEED_RETURN_TOKEN) || /%|\bpercent(?:age)?\b/i.test(reply))) ||
      !factsAccept(reply, slot.speaker, context, peerAsset, spoken)) {
      problems.push(slot.speaker === 'thanks' ? `${slot.field}: ${SPOKEN_THANKS_GUIDANCE}` : spoken ? slot.speaker === 'returns' ?
        `${slot.field}: react to the opener’s specific concern with no return, trade, news, or figures of your own.` :
        slot.speaker === 'suggest' ?
          `${slot.field}: state only the verified past action with {{tradeDate}} and, if used, the verified earlier sale and its supplied timing. Don’t supply your own timing or add a closing.` :
          `${slot.field}: use only the supplied facts, no figures or headlines.` :
        slot.speaker === 'returns' ?
        `${slot.field}: react to the opener in a separate sentence. Leave your own portfolio return to the app and do not claim a trade caused it.` :
        slot.speaker === 'ask' && context.publicFacts?.clarification ?
          `${slot.field}: give only the question about your own decision. Leave the holdings answer to the app.` :
        slot.speaker === 'suggest' ?
          (context.publicFacts?.peerHasHistory
            ? `${slot.field}: state the verified buy of ${peerAsset ? assetDisplayName(peerAsset) : 'the verified asset'} using “bought some” if you use “bought”; if you mention an earlier verified sale, put it first (“sold some … and bought some${context.publicFacts?.peerSaleSameAsset ? (context.publicFacts?.peerSaleSameDay ? ' back on the same day' : ' back') : ''}”); end with a separate closing sentence using exactly one of {{history}} or {{basis}} and add no raw figures, trade history or market claims.`
            : `${slot.field}: state the verified buy of ${peerAsset ? assetDisplayName(peerAsset) : 'the verified asset'} using “bought some” if you use “bought”; if you mention an earlier verified sale, put it first (“sold some … and bought some${context.publicFacts?.peerSaleSameAsset ? (context.publicFacts?.peerSaleSameDay ? ' back on the same day' : ' back') : ''}”); leave the closing sentence to the app and use no dollar figures, trade counts, or market claims.`) :
          `${slot.field}: copy required tokens literally. Use only assets verified for this speaker and no raw numbers.`);
    } else if (!slotAccepts(
      slot.speaker, reply, context.result, peerAsset, context.publicFacts?.clarification, context.publicFacts?.assetNames, Boolean(spoken),
    ) || (!spoken && slot.speaker === 'suggest' && STATES_SALE.test(reply) && !(
      context.publicFacts?.peerSaleSymbol &&
      sentences(reply).some((sentence) =>
        STATES_SALE.test(sentence) &&
        textMentionsAsset(sentence, context.publicFacts!.peerSaleSymbol!, context.publicFacts?.assetNames?.[context.publicFacts.peerSaleSymbol!]))
    ))) {
      const correction = slot.speaker === 'ask' ? (spoken
        ? 'ask one casual question about what they already did, not what they would do or advise.'
        : 'ask what they already did with “What did you” or “How did you”.') :
        slot.speaker === 'suggest' ? `state the verified past buy you already made involving ${peerAsset ? assetDisplayName(peerAsset) : 'the verified asset'}. A sale may be added only when that sale is verified, and a sale cannot replace the buy — no suggest, recommend, or consider.` :
        slot.speaker === 'acronymAsk' ? `ask only what ${peerAsset ? assetDisplayName(peerAsset) : 'the opaque label'} is (e.g. “What is XE?”).` :
        slot.speaker === 'acronymAnswer' ? `say what ${peerAsset ? assetDisplayName(peerAsset) : 'it'} is in plain English, with no question or trade decision.` :
        slot.speaker === 'triggerAsk' ? 'ask a varied past-tense question about what led to that already-named decision, with no advice.' :
        slot.speaker === 'triggerAnswer' ? 'explain why you already made that decision and cite only a supplied trade-date news token.' :
        slot.speaker === 'thanks' ? SPOKEN_THANKS_GUIDANCE :
        slot.speaker === 'returns' && spoken ? `react to the specific concern in your own words, then end with “${SPOKEN_HELP_QUESTION}” as the only question.` :
        slot.speaker === 'returns' && context.publicFacts?.clarification ? 'end with a factual question like “What were you holding?”' :
        'write in first person, without advice or a question.';
      problems.push(`${slot.field}: ${correction}`);
    } else if (repeatsSameThread(
      normalizeWording(uniqueWording(reply), symbols),
      [opener, ...replies, ...sameThread].filter(Boolean).map((line) => normalizeWording(uniqueWording(line), symbols)),
    )) {
      problems.push(`${slot.field}: reply directly to the prior turn in your own words without repeating the opener or an earlier comment.`);
    } else if (repeatsPublicText(uniqueWording(reply), [opener, ...replies, ...recent].filter(Boolean).map(uniqueWording))) {
      problems.push(`${slot.field}: use a different wording and angle.`);
    }
    const role = slot.speaker;
    const normalizeRole = (line: string) => normalizeWording(
      role === 'ask' ? line.split(/[.!]\s+/).at(-1) ?? line : uniqueWording(line), symbols,
    );
    if ((role === 'ask' || role === 'suggest' || role === 'thanks' ||
      (context.publicFacts && (role === 'returns' || role === 'congrats'))) &&
      repeatsRole(normalizeRole(reply),
        recentAdvice.flatMap((lines) => (role === 'congrats' ? [lines.congrats, lines.secondCongrats] : [lines[role]])
          .flatMap((line) => line ? [normalizeRole(line)] : [])))) {
      problems.push(`${slot.field}: this is too similar to a recent thread. Use a distinct angle and sentence structure.`);
    }
    replies.push(reply);
  }
  return problems.length ? reject([...new Set(problems)].join(' ')) : { opener, replies };
}
