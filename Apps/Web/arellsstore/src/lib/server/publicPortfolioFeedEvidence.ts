import type { FeedPerformance, FeedReplyTrade } from '../agentFeed';
import { DISCUSSION_SAMPLE_TOLERANCE_MS, type PublicPortfolioAgent, type PublicPortfolioSnapshot, type PublicPortfolioTrade } from '../publicPortfolio';
import { validateFeedText, type FeedTextContext } from './agentFeedText';

const DAY = 86_400_000;
const TRADE_AGE = 7 * DAY;
const MAX_HOLDINGS = 512;
const MAX_TRADES = 512;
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
  trade: FeedReplyTrade | null;
};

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

export function isFreshPublicEvidence(evidence: PublicFeedEvidence, now: number, maxAgeHours: number): boolean {
  const earliest = now - maxAgeHours * 3_600_000;
  return evidence.periodEnd >= earliest && evidence.observedAt >= evidence.periodEnd && evidence.observedAt <= now;
}

/** Snapshot performance is the adapter's verified 24hr percentage; USD PnL is not a percentage or a substitute. */
export function buildPublicFeedEvidence(
  agent: PublicPortfolioAgent,
  snapshot: PublicPortfolioSnapshot | null | undefined,
  now: number,
  maxAgeHours: number,
): PublicFeedEvidence | null {
  if (!snapshot) return null;
  const performance = snapshot.discussionDay ? snapshot.discussionPerformance : snapshot.performance;
  if (!performance || !Number.isFinite(performance.changePercent)) return null;
  const periodStart = parseTime(performance.periodStart);
  const periodEnd = parseTime(performance.periodEnd);
  const observedAt = parseTime(snapshot.observedAt);
  const nominalStart = snapshot.discussionDay ? parseTime(snapshot.discussionDay) : periodStart;
  if (!Number.isFinite(nominalStart) || !Number.isFinite(periodStart) || !Number.isFinite(periodEnd)) return null;
  if (snapshot.discussionDay) {
    if (!/^\d{4}-\d\d-\d\d$/.test(snapshot.discussionDay) ||
      Math.abs(periodStart - nominalStart) > DISCUSSION_SAMPLE_TOLERANCE_MS ||
      Math.abs(periodEnd - (nominalStart + DAY)) > DISCUSSION_SAMPLE_TOLERANCE_MS ||
      nominalStart + DAY > now) return null;
  } else if (periodEnd - periodStart !== DAY) return null;
  const evidence: PublicFeedEvidence = {
    agent,
    cohort: snapshot.discussionDay ?? `${periodStart}:${periodEnd}`,
    performance: {
      changePercent: performance.changePercent,
      periodStart: new Date(periodStart).toISOString(),
      periodEnd: new Date(periodEnd).toISOString(),
    },
    periodStart,
    periodEnd,
    observedAt,
    trade: null,
  };
  if (!isFreshPublicEvidence(evidence, now, maxAgeHours)) return null;

  if (performance.changePercent > 0 && Array.isArray(snapshot.trades)) {
    let latest = -Infinity;
    for (const trade of snapshot.trades.slice(0, MAX_TRADES)) {
      if (!trade) continue;
      const time = parseTime(trade.occurredAt);
      if (!Number.isFinite(time) || time > periodEnd || time < periodEnd - TRADE_AGE || time < latest) continue;
      const verified = copyPublicReplyTrade({ ...trade, sourceUrl: agent.sourceUrl });
      if (verified && (time > latest || !evidence.trade || verified.id < evidence.trade.id)) {
        evidence.trade = verified;
        latest = time;
      }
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
const RESULT = /^my (?:whole |entire |overall )?portfolio (?:(?:was|ended|finished|moved|went) (?:up|down|higher|lower)|(?:was|ended|finished) (?:unchanged|flat)|stayed the same|gained|rose|fell|declined|lost ground|(?:posted|showed|recorded|had) a (?:gain|loss))(?: overall)?[.!]$/i;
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
  return RESULT.test(body.trim());
}

export function validatePublicFeedText(
  output: unknown,
  context: FeedTextContext,
  symbols: ReadonlySet<string>,
  recent: readonly string[],
): ReturnType<typeof validateFeedText> {
  const draft = validateFeedText(output, context, symbols, recent);
  if (!draft) return null;
  const [result, reflection, extra] = sentences(draft.opener);
  if (!result || !RESULT.test(result) || extra ||
    !reflection || !reflection.endsWith('.') || !/^i (?:can|could|should) /i.test(reflection) ||
    !processOnly(reflection, FOLLOW_UP)) return null;
  const replies: string[] = [];
  for (const [index, reply] of draft.replies.entries()) {
    const speaker = context.replies[index].speaker;
    // A reply is a question, a useful next step, or a reply to that step—not
    // an assertion about what a portfolio, security, or investor has done.
    if (!sentences(reply).every((sentence) =>
      (sentence.endsWith('?') && processOnly(sentence, REFLECTION)) ||
      processOnly(sentence, speaker === 'gainer' ? NEXT_STEP : FOLLOW_UP),
    )) break;
    replies.push(reply);
  }
  return { opener: draft.opener, replies };
}
