import { setTimeout as delay } from 'node:timers/promises';
import type { FeedAuthor, FeedNews, FeedPage, FeedPost, FeedReply, FeedReplyTrade } from '../agentFeed';
import { FEED_RETURN_TOKEN, feedReturnPhrase, normalizeSavedFeedReturn } from '../feedReturn';
import { assetDisplayName, assetTicker, decisionNeedsAcronymClarify, isCryptoSymbol, isStablecoin, namesFuturesAsSpot, preferAssetNamesInProse } from '../assetDisplayName';
import { DISCUSSION_SAMPLE_TOLERANCE_MS, feedAssetKey, type PublicPortfolioAgent } from '../publicPortfolio';
import { publicTradeSuggestion } from '../publicTradeSuggestion';
import { countNonStablecoins, withDiversificationSentence } from '../diversification';
import {
  SPOKEN_HELP_QUESTION, SPOKEN_THANKS_GUIDANCE, spokenHelpReaction, spokenPortfolioClosing, spokenTradeAge,
} from './agentConversationFacts';
import { agentEnvironment } from './agentEnvironment';
import { FeedTextProviderError, type AgentFeedTextProvider, type FeedTextContext } from './agentFeedText';
import {
  getPublicPortfolioAgentByHandle,
  isPublicPortfolioSnapshotStale,
  listPublicPortfolioAgents,
  readPublicPortfolioSnapshot,
  readPublicPortfolioSyncStatus,
} from './publicPortfolios';
import {
  buildDailyLeaderboard, isLeaderboardFreshForDay, readDailyLeaderboard,
  snapshotQualifyingReturn, writeDailyLeaderboard,
} from './leaderboard';
import {
  EVIDENCE_CLOSINGS, OPEN_POSITION_CLOSINGS,
  addPublicFeedSymbols, buildPublicFeedEvidence, copyPublicPerformance, copyPublicReplyTrade,
  evidenceAssetName, isBarePublicPortfolioRecap, memberSnapshotToPublicSnapshot, validatePublicFeedText,
  type DraftWording, type PublicFeedEvidence, type SpokenDecision,
} from './publicPortfolioFeedEvidence';
import { listPublishingAgentProfiles, type AgentProfile } from './agentProfiles';
import { publishSavedThread, readSavedThread, type SavedThread } from './agentFeedStore';
import { readInvestmentSnapshot } from './investments';
import { readMemberDiscussableReturn, readMemberMultiYearReturnPercents } from './investments/memberReturns';
import { copyPublicFeedNews, getPublicFeedAssetMoves, type ReportedAssetMove } from './publicPortfolioFeedNews';
import {
  acquirePublicFeedLease, clearPendingPublicFeedDraft, finishPublicFeedLease, publicFeedDigest, publishPublicSavedThread,
  readPendingPublicFeedDraft, readPublicFeedActivity, readPublicFeedControl, readPublicReferencedThread, readPublicSavedThread,
  readPublicThreadRefs, readRecentPublicFeedDrafts, recordPublicFeedTick, rememberPublicFeedReviewDraft, reservePublicFeedCall,
  reservePublicFeedPost, settlePublicFeedPost, withinPublicFeedDeadline, writePendingPublicFeedDraft, PublicFeedTimeout,
  DRAFT_ATTEMPTS_PER_BURST, DRAFT_RETRY_COOLDOWN_MS,
  type PendingPublicFeedDraft, type PublicFeedActivity, type PublicFeedConversationStyle, type PublicFeedReviewDraft,
  type SavedPublicReply, type SavedPublicThread,
} from './publicPortfolioFeedStore';

const PAGE_SIZE = 10;
const WORK_MS = 48_000;
const FINISH_MS = 2_000;
const READ_MS = 9_000;
const RECENT_THREADS = 10;
const DAY_MS = 86_400_000;
/** Keep S3 snapshot reads bounded while still completing a 700-agent leaderboard rebuild quickly. */
const SNAPSHOT_READ_CONCURRENCY = 32;
/** Always sample a dedicated slice of Top-100 advisors so bottom performers never starve for a commenter out of 700 agents. */
const TOP_ADVISORS_PER_RUN = 24;
const STATUS_READ_MS = 30_000;
const STATUS_SNAPSHOT_SCAN_MS = 60_000;
const STATUS_SNAPSHOT_WAIT_MS = 3_000;
const STATUS_SNAPSHOT_CACHE_MS = 10_000;
const STATUS_SNAPSHOT_CONCURRENCY = 20;
type SnapshotArray = Array<Awaited<ReturnType<typeof readPublicPortfolioSnapshot>>>;
type StatusSnapshotGlobal = {
  cache: { expiresAt: number; snapshots: SnapshotArray } | null;
  refresh: Promise<SnapshotArray> | null;
  live: SnapshotArray | null;
};
const statusSnapshotGlobalKey = '__arellsPublicFeedStatusSnapshots';
function getStatusSnapshotState(): StatusSnapshotGlobal {
  const host = globalThis as Record<string, unknown>;
  if (!host[statusSnapshotGlobalKey]) {
    host[statusSnapshotGlobalKey] = { cache: null, refresh: null, live: null };
  }
  return host[statusSnapshotGlobalKey] as StatusSnapshotGlobal;
}
/** Local watch burns attempts on rejected drafts; keep the 5s loop from stalling on the daily cap. */
const LOCAL_DAILY_GROK_CALLS = 500;

function setting(name: string, fallback: number, min: number, max: number) {
  const raw = agentEnvironment(`PUBLIC_PORTFOLIO_FEED_${name}`);
  return raw && /^\d+$/.test(raw) ? Math.min(max, Math.max(min, Number(raw))) : fallback;
}

async function readFeedSnapshots(
  handles: readonly string[],
  deadline: number,
  concurrency = SNAPSHOT_READ_CONCURRENCY,
  target?: SnapshotArray,
) {
  const snapshots: SnapshotArray = target ?? Array.from({ length: handles.length }, () => null);
  let next = 0;
  async function readNext() {
    while (next < handles.length && Date.now() < deadline) {
      const index = next++;
      try {
        snapshots[index] = await withinPublicFeedDeadline(
          deadline,
          () => readPublicPortfolioSnapshot(handles[index], { repair: false }),
        );
      } catch {
        snapshots[index] = null; // No substitute for an unavailable source.
      }
    }
  }
  await Promise.all(Array.from({ length: Math.min(concurrency, handles.length) }, () => readNext()));
  return snapshots;
}

const DAILY_CALLS_PER_ACCOUNT = 8;

/** Scale daily model-call budget with active accounts; configuredMin=0 remains a hard kill-switch. */
export function computeDailyCallCap(
  configuredMin: number,
  activeAccounts: number,
  callsPerAccount = DAILY_CALLS_PER_ACCOUNT,
): number {
  if (configuredMin === 0) return 0;
  return Math.max(configuredMin, Math.max(0, activeAccounts) * Math.max(0, callsPerAccount));
}

function settings() {
  return {
    // EventBridge’s floor is 1 minute; within each tick, posts can land every few seconds.
    cadence: setting('CADENCE_MINUTES', 1, 1, 1440),
    calls: process.env.NODE_ENV === 'development' ? LOCAL_DAILY_GROK_CALLS : setting('MAX_DAILY_CALLS', 50_000, 0, 100_000),
    callsPerAccount: setting('CALLS_PER_ACCOUNT', DAILY_CALLS_PER_ACCOUNT, 0, 100),
    posts: setting('POSTS_PER_RUN', 4, 1, 4),
    spacingMs: setting('POST_SPACING_SECONDS', 5, 0, 30) * 1000,
    // Local: sample the full roster so trade-capable gainer advisors are not left out of a small draw.
    snapshots: process.env.NODE_ENV === 'development' ? 100 : setting('SNAPSHOTS_PER_RUN', 20, 2, 32),
    // Top-100 performers may comment unlimited times per day unless explicitly capped via env.
    peerReplies: agentEnvironment('PUBLIC_PORTFOLIO_FEED_MAX_DAILY_PEER_REPLIES')
      ? setting('MAX_DAILY_PEER_REPLIES', Number.POSITIVE_INFINITY, 1, 100_000)
      : Number.POSITIVE_INFINITY,
  };
}

type FeedOptions = { handle?: string; postId?: string; cursor?: string; activity?: PublicFeedActivity };

function author({ handle, name, avatarUrl }: PublicPortfolioAgent): FeedAuthor {
  return { handle, name, avatarUrl };
}

export function isAdviceThread(handle: string, replies: SavedPublicReply[]) {
  const [returns, ask, suggest, fourth, fifth] = replies;
  const core = Boolean(returns && ask && suggest) &&
    returns.handle !== handle && ask.handle === handle && ask.body.endsWith('?') &&
    suggest.handle === returns.handle && Boolean(suggest.trade);
  if (!core) return false;
  // Opaque-asset exception: decision → “What is X?” → plain-English answer (legacy 5 replies).
  if (replies.length === 5) {
    return fourth.handle === handle && fourth.body.endsWith('?') &&
      fifth.handle === returns.handle && !fifth.body.includes('?');
  }
  // Ticker path continues: trigger question → why / trade-date news / long-term health.
  if (replies.length === 7) {
    const [, , , acronymAsk, acronymAnswer, triggerAsk, triggerAnswer] = replies;
    return acronymAsk.handle === handle && acronymAsk.body.endsWith('?') &&
      acronymAnswer.handle === returns.handle && !acronymAnswer.body.includes('?') &&
      triggerAsk.handle === handle && triggerAsk.body.endsWith('?') &&
      triggerAnswer.handle === returns.handle && !triggerAnswer.body.includes('?');
  }
  return replies.length === 3 || replies.length === 4 && fourth.handle === handle;
}

function draftWording({ handle, body, replies }: SavedPublicThread): DraftWording {
  const [returns, ask, suggest] = replies;
  if (!isAdviceThread(handle, replies)) {
    return { opener: body, congrats: returns?.body, secondCongrats: ask?.body };
  }
  return { opener: body, returns: returns.body, ask: ask.body, suggest: suggest.body };
}

function withoutStockReaction(text: string) {
  return text.replace(/^(?:same here|oh cool)[,.!:]?\s+(.)/i, (_, letter: string) => letter.toUpperCase());
}

type DiversificationMeta = { assetCount: number; historyYears: number | null };

function project(
  thread: SavedPublicThread, handle?: string, activity?: PublicFeedActivity,
  diversification?: ReadonlyMap<string, DiversificationMeta>,
): FeedPost | null {
  const seenReplies = new Set<string>();
  const uniqueReplies = thread.replies.filter(({ id }) => {
    if (seenReplies.has(id)) return false;
    seenReplies.add(id);
    return true;
  });
  const isAdvice = isAdviceThread(thread.handle, uniqueReplies);
  // Only legacy advice hides the historical fourth author close. Spoken posts keep all saved replies.
  const visibleReplies = isAdvice && thread.conversationStyle !== 'spoken'
    ? uniqueReplies.slice(0, uniqueReplies.length >= 7 ? 7 : uniqueReplies.length >= 5 ? 5 : 3)
    : uniqueReplies;
  // Every question must be answered, so a thread that still ends on a question is never shown.
  const last = visibleReplies.at(-1)?.body ?? thread.body;
  if (last.includes('?')) return null;
  const owner = getPublicPortfolioAgentByHandle(thread.handle);
  if (!owner || (handle && activity === 'posts' && owner.handle !== handle) ||
    (handle && activity === 'replies' && owner.handle === handle)) return null;
  // Generated drafts already use formatted facts. Legacy cleanup must not
  // rewrite a percentage quoted verbatim from a news headline.
  const legacy = !thread.draftAngle && thread.conversationStyle !== 'spoken';
  const opener = legacy
    ? thread.body.replace(/(?<=[.!])\s+[\p{L}\d_.:/+-]+ (?:drove the biggest (?:jump|drop)|was the main position in focus)\.$/iu, '')
    : thread.body;
  const post: FeedPost = {
    id: thread.id, author: author(owner), createdAt: thread.createdAt,
    body: withoutNewsTitleParens(legacy ? normalizeSavedFeedReturn(opener, thread.performance.changePercent) : opener),
    performance: copyPublicPerformance(thread.performance), replies: [],
  };
  let replies = post.replies;
  let related = !handle || owner.handle === handle;
  const badged = new Set([owner.handle]);
  for (const [index, entry] of visibleReplies.entries()) {
    const speaker = getPublicPortfolioAgentByHandle(entry.handle);
    if (!speaker) break; // No orphaned child replies.
    const trade = entry.trade && copyPublicReplyTrade(entry.trade);
    let body = entry.body || (trade ? publicTradeSuggestion(trade) : '');
    if (legacy && index === 0 && !trade && entry.performance) {
      body = normalizeSavedFeedReturn(body, entry.performance.changePercent);
      if (isAdvice) body = withoutStockReaction(body);
    } else if (isAdvice && index === 2) {
      if (legacy) body = withoutStockReaction(body);
      // Legacy “My suggestion:” prefixes are stripped for display.
      body = body.replace(/^\s*(?:my suggestion(?: is)?|i suggest|i recommend)\s*[:.]?\s*/i, '');
    }
    body = withoutNewsTitleParens(body);
    if (thread.conversationStyle !== 'spoken' && index === visibleReplies.length - 1) {
      const meta = diversification?.get(speaker.handle);
      body = withDiversificationSentence(body, meta?.assetCount, meta?.historyYears);
    }
    const newsSources = publicNewsSources(entry.newsSources);
    const reply: FeedReply = {
      id: entry.id, author: author(speaker), body,
      createdAt: entry.createdAt ?? thread.createdAt,
      replies: [],
      ...(!badged.has(speaker.handle) && entry.performance ? { performance: copyPublicPerformance(entry.performance) } : {}),
      ...(trade ? { trade } : {}),
      ...(newsSources.length > 0 && { newsSources }),
    };
    if (entry.performance) badged.add(speaker.handle);
    related ||= speaker.handle === handle;
    replies.push(reply);
    replies = reply.replies;
  }
  const news = thread.news && copyPublicFeedNews(thread.news);
  if (news) post.news = news;
  const newsSources = publicNewsSources(thread.newsSources);
  if (newsSources.length > 0) post.newsSources = newsSources;
  return related ? post : null;
}

/** Older citations wrapped the headline in parentheses. Show the title without them. */
function withoutNewsTitleParens(body: string) {
  return body.replace(/ (rose|fell) \(“([\s\S]*?)”\)/g, ' $1: “$2”');
}

function publicNewsSources(value: FeedNews[] | undefined): FeedNews[] {
  if (!Array.isArray(value)) return [];
  return value.slice(0, 2).flatMap((source) => {
    const news = copyPublicFeedNews(source);
    return news ? [news] : [];
  });
}

/** Global public threads or activity for one allowlisted public profile, never private agent data. */
export async function readPublicPortfolioFeed(options: FeedOptions): Promise<FeedPage> {
  const profile = options.handle === undefined ? undefined : getPublicPortfolioAgentByHandle(options.handle);
  if (options.handle !== undefined && !profile) return { posts: [], nextCursor: null };
  const handle = profile?.handle;
  const deadline = Date.now() + READ_MS;
  const [{ refs, hasMore }, linked] = await Promise.all([
    readPublicThreadRefs({ handle, activity: options.activity, cursor: options.cursor }, deadline),
    handle && options.postId ? readPublicSavedThread(options.postId, deadline) : null,
  ]);
  const posts: FeedPost[] = [];
  const seenPosts = new Set<string>();
  let consumed = 0;
  const diversification = new Map<string, DiversificationMeta>();
  const ensureDiversification = async (speakerHandle: string) => {
    if (diversification.has(speakerHandle)) return;
    const snap = await readPublicPortfolioSnapshot(speakerHandle, { maxAgeMs: Infinity, repair: false }).catch(() => null);
    const assetCount = snap ? countNonStablecoins(snap.holdings.map((h) => h.symbol), isStablecoin) : 0;
    const historyYears = snap && typeof snap.historyYears === 'number' && Number.isFinite(snap.historyYears)
      ? snap.historyYears
      : null;
    diversification.set(speakerHandle, { assetCount, historyYears });
  };

  while (posts.length < PAGE_SIZE && consumed < refs.length) {
    const batch = await Promise.all(refs.slice(consumed, consumed + 6).map(async (ref) => {
      const thread = await readPublicReferencedThread(ref, deadline);
      if (!thread) return null;
      // Keep portfolio-only updates on profiles, but do not show them as Home discussions.
      if (!handle && !thread.replies.length && isBarePublicPortfolioRecap(thread.body)) return null;
      const lastReply = thread.replies.at(-1);
      if (lastReply && thread.conversationStyle !== 'spoken') await ensureDiversification(lastReply.handle);
      return project(thread, handle, options.activity, diversification);
    }));
    for (const post of batch) {
      consumed++;
      if (post && !seenPosts.has(post.id)) {
        seenPosts.add(post.id);
        posts.push(post);
      }
      if (posts.length >= PAGE_SIZE) break;
    }
  }

  // An old thread can be opened regardless of which activity tab is selected.
  if (linked && !seenPosts.has(linked.id)) {
    const lastReply = linked.replies.at(-1);
    if (lastReply && linked.conversationStyle !== 'spoken') await ensureDiversification(lastReply.handle);
    const anchored = project(linked, handle, undefined, diversification);
    if (anchored) posts.push(anchored);
  }
  posts.sort((a, b) => b.createdAt.localeCompare(a.createdAt) || a.id.localeCompare(b.id));
  return { posts, nextCursor: hasMore || consumed < refs.length ? refs[consumed - 1]?.cursor ?? null : null };
}

/** Decision asset for prompts/validation: the verified buy/hold instrument, else history. */
function decisionAsset(peer: PublicFeedEvidence): string {
  const symbol = peer.trade?.symbol ?? peer.history?.symbol ?? '';
  return feedAssetKey(symbol);
}

/** Only a Top-100 performer who is up more than the author, with a verified past trade, may comment. */
function agentSourceClass(sourceUrl: string): 'crypto' | 'stock' | null {
  if (!sourceUrl) return null;
  if (sourceUrl.includes('hyperliquid.xyz')) return 'crypto';
  const etf = /\/etf\/([a-z0-9.-]+)$/i.exec(sourceUrl)?.[1];
  if (etf) return isCryptoSymbol(etf) ? 'crypto' : 'stock';
  return null;
}

/** Classify a poster or advisor as crypto vs stock from source URL, verified trade, and holdings. */
export function evidenceAssetClass(evidence: PublicFeedEvidence): 'crypto' | 'stock' {
  const fromSource = agentSourceClass(evidence.agent.sourceUrl);
  if (fromSource) return fromSource;
  if (evidence.trade && isCryptoSymbol(evidence.trade.symbol)) return 'crypto';
  if (evidence.holdings.some(isCryptoSymbol)) return 'crypto';
  return 'stock';
}

export function findTradingPeer(
  owner: PublicFeedEvidence,
  candidates: PublicFeedEvidence[],
  excluded: ReadonlySet<string>,
  top100Ids?: ReadonlySet<string>,
) {
  const eligible = candidates.filter((candidate) =>
    candidate.agent.handle !== owner.agent.handle &&
    !excluded.has(candidate.agent.handle) &&
    (!top100Ids || top100Ids.has(candidate.agent.handle)) &&
    candidate.performance.changePercent > 0 &&
    candidate.performance.changePercent > owner.performance.changePercent &&
    candidate.trade && (candidate.trade.action === 'bought' || candidate.trade.action === 'opened-long' || candidate.trade.action === 'opened-short'),
  );
  // Match crypto posts to top crypto traders/ETFs and stock posts to top stock ETFs/traders,
  // falling back to the other class when none of the same class are eligible.
  const ownerClass = evidenceAssetClass(owner);
  return eligible.find((candidate) => evidenceAssetClass(candidate) === ownerClass) ?? eligible[0];
}

function threadId(handle: string, period: string) {
  return publicFeedDigest(`public:${handle}:${period}`).slice(0, 32);
}

function dailyId({ agent, cohort, periodEnd }: PublicFeedEvidence) {
  const day = cohort.includes(':') ? new Date(periodEnd - 1).toISOString().slice(0, 10) : cohort;
  return threadId(agent.handle, day);
}

const FIELD_NAMES = ['firstComment', 'question', 'suggestion', 'secondComment', 'clarify', 'triggerQuestion', 'triggerAnswer'] as const;
type SlotSpeaker = FeedTextContext['replies'][number]['speaker'];
const DISCUSSION_ANGLES = [
  'how much exposure feels comfortable', 'what counts as enough evidence before changing course',
  'which holding deserves more time', 'how to separate one result from a longer record',
  'whether a result changes the original reason for owning an asset', 'how to put one concentrated position in perspective',
  'what to review at the next portfolio check', 'how to distinguish realized results from open positions',
  'how a long-term view changes the reaction to one rough result', 'how to avoid overreacting to a strong result',
  'what would make a holding worth reconsidering', 'what lesson from the trade record is most relevant now',
];
const SPOKEN_ANGLES = [
  'feeling pulled to change too much at once', 'whether to wait and see or make a change',
  'worry about having too much in one place', 'whether to stop checking so often',
  'wondering if the original plan still feels right', 'second-guessing how much to keep invested',
  'whether to change anything before the next check', 'worry about mistaking a rough patch for a bigger problem',
  'being tempted to add more than planned', 'whether to leave enough room for a setback',
  'wanting a simpler mix', 'whether a recent move was made too quickly',
];
const OPENER_STYLES = [
  'Lead with how this result feels right now.',
  'Start with the detail that stood out, and say why it matters to me.',
  'Contrast my immediate reaction with how I look at the result now.',
  'Start with a short, conversational observation about my own portfolio.',
];
const QUESTION_STYLES = [
  'Ask what they already did with that part of the portfolio.',
  'Ask how they handled the part that matters most.',
  'Ask what move they made when things got unclear.',
  'Ask how they got through a similar stretch.',
];
const DECISION_STYLES = [
  'Lead with the concrete move I already made.',
  'Start with what I did first, then why it fit me.',
  'Name the action from my record before anything else.',
  'Describe the trade I took in plain past tense.',
  'Open with what I bought or held.',
  'Say what I did when the same kind of pressure showed up.',
  'Lead with my actual decision, not a tip for anyone else.',
  'Start from the fill on my record and stay in past tense.',
  'Mention the move I already took, then one short reason it was mine.',
  'Describe what I did with the named asset, not what someone else should do.',
  'Open with my past action on the asset before any reflection.',
  'Keep the focus on the decision I already made.',
];
const TRIGGER_STYLES = [
  'Ask what led me to make that move.',
  'Ask why I took that step when I did.',
  'Ask what pushed that decision for me.',
  'Ask how I decided on that move at the time.',
  'Ask what I was responding to when I made that call.',
  'Ask why that trade fit my situation then.',
];
type TurnMoves = { opener: ReportedAssetMove[]; returns: ReportedAssetMove[]; decision: ReportedAssetMove[] };
const TURN_ORDER = ['opener', 'firstComment', 'question', 'suggestion'] as const;
const SPOKEN_TURN_ORDER = [...TURN_ORDER, 'thanks'] as const;
type TurnField = typeof SPOKEN_TURN_ORDER[number];
const REVIEW_FIELD = { opener: 'opener', firstComment: 'returns', question: 'ask', suggestion: 'suggest', thanks: 'thanks' } as const;

function reviewDraftWording(drafts: readonly PublicFeedReviewDraft[]): DraftWording[] {
  return drafts.map(({ opener, returns, ask, suggest, thanks }) => ({ opener, returns, ask, suggest, thanks }));
}

function draftLead(role: TurnField, text: string) {
  const wording = role === 'firstComment' ? spokenHelpReaction(text) ?? text : text;
  const cleaned = wording.replace(/\{\{[^}]+\}\}/g, ' ').replace(/\s+/g, ' ').trim();
  // Clarification answers share a holdings prefix; compare the decision question itself.
  const expanded = role === 'question' ? cleaned
    .replace(/\b(what|how)['’]d you\b/gi, '$1 did you')
    .replace(/\b(what|how)['’]ve you\b/gi, '$1 have you') : cleaned;
  const source = role === 'question' ? expanded.match(/\b(?:what|how) (?:did|have) you\b[^?]*/i)?.[0] ?? expanded : expanded;
  const words = source.toLowerCase().match(/[a-z]+/g) ?? [];
  const rest = role === 'question' && (words[0] === 'what' || words[0] === 'how') &&
    (words[1] === 'did' || words[1] === 'have') && words[2] === 'you'
    ? words.slice(3) : words;
  return rest.slice(0, 6).join(' ');
}

function focusForTurn(
  focus: string,
  field: TurnField,
  acceptedSoFar: readonly string[],
  moveInstructions: readonly string[] = [],
) {
  const prefix = `${field === 'opener' ? 'opener' : field}:`;
  const scoped = focus.split('\n').filter((line) => line.startsWith(prefix)).join('\n') || focus;
  const prior = acceptedSoFar.map((line) => line.replace(/\{\{[^}]+\}\}/g, 'the supplied fact'));
  const moveFields = moveInstructions.map((_, index) => `moveRewrite${index + 1}`);
  const activeFields = [field, ...moveFields].join(' and ');
  return `${[scoped, ...moveInstructions].join('\n')}\nWrite only ${activeFields}. Return empty strings for every other field.` +
    (prior.length ? `\nAccepted lines so far:\n${prior.join('\n')}` : '');
}

const STOCK_HORIZON = /\blong[- ]term\b|\blong haul\b/i;

function repeatsFiveDrafts(role: TurnField, text: string, drafts: readonly PublicFeedReviewDraft[]) {
  if (!drafts.length) return false;
  const prior = drafts.map((draft) => draft[REVIEW_FIELD[role]]).filter((line): line is string => Boolean(line));
  const lead = draftLead(role, text);
  if (lead && prior.some((line) => draftLead(role, line) === lead)) return true;
  // Asset names change the opening words, so also reject a repeated long-term closer.
  return role === 'suggestion' && STOCK_HORIZON.test(text) && prior.some((line) => STOCK_HORIZON.test(line));
}

/**
 * One conversation per post. Only a gainer up more than the author may comment — never a loss, never a
 * two-gainer congratulations thread. Flow: gainer reacts → author asks what they did → gainer reports a
 * verified past buy. A sale may be mentioned beside that buy and cannot replace it. Spoken threads
 * end with the author's thanks; legacy opaque-ticker clarifications stay within the original three comments.
 */
function threadContext(
  owner: PublicFeedEvidence, advice: PublicFeedEvidence | null, congrats: number,
  angle: string, clarification: boolean, styleSeed: number, moves: TurnMoves, suggestionStyleSeed = styleSeed,
  conversationStyle?: PublicFeedConversationStyle,
): FeedTextContext {
  const spoken = conversationStyle === 'spoken';
  const change = owner.performance.changePercent;
  const result = change > 0 ? 'gain' : change < 0 ? 'loss' : 'flat';
  const completedEarlier = new Date(owner.periodEnd).toISOString().slice(0, 10) !== new Date(Date.now()).toISOString().slice(0, 10);
  const style = OPENER_STYLES[styleSeed % OPENER_STYLES.length];
  const questionStyle = QUESTION_STYLES[(styleSeed >> 2) % QUESTION_STYLES.length];
  const parts: string[] = spoken ? [
    `opener: ${result === 'loss' ? 'Share that your investments were down in general' :
      result === 'gain' ? 'Share that your investments were up in general' : 'Share that your investments didn’t move much'}. ` +
    `Give one concrete worry or choice you’re thinking over. A possible angle is ${angle}; say it in your own words. ` +
    'Start mid-conversation. No amounts, percentages, named news, cause for the result, asset rankings, advice, or question. ' +
    (completedEarlier ? 'Talk about how you feel now without calling the move today’s result.' : ''),
  ] : [
    `opener: ${result === 'loss' ? 'Share a setback, doubt, or frustration' :
      result === 'gain' ? 'Share a good moment, relief, or a reason to stay cautious' :
      'Share an observation about the flat result'}. ${style} ` +
    `${FEED_RETURN_TOKEN} is optional. No question or advice. ` +
    (completedEarlier ? 'This sample ended before today UTC. Current feelings are fine, but don’t describe the measured return as today’s move. ' : '') +
    (clarification ? 'Do not name a holding in this opener; the commenter will ask. The cited news sentence is the only place an asset may appear. ' : '') +
    `Topic to explore: ${angle}.`,
  ];
  const replies: FeedTextContext['replies'] = [];
  const asset = advice ? decisionAsset(advice) : '';
  const assetLabel = advice && asset ? evidenceAssetName(advice, asset) : '';
  const assetCode = asset ? assetTicker(asset) : '';
  const opaqueAsset = Boolean(asset && assetLabel && decisionNeedsAcronymClarify(assetLabel, asset));
  const hasHistory = !spoken && Boolean(advice?.history && advice.history.realizedPnlUsd > 0);
  const sale = advice?.sale ?? null;
  const saleAsset = sale ? feedAssetKey(sale.symbol) : '';
  const saleLabel = saleAsset && advice ? evidenceAssetName(advice, saleAsset) : '';
  const sameSaleAsset = Boolean(saleAsset && asset && saleAsset.toUpperCase() === asset.toUpperCase());
  const sameSaleDay = Boolean(sale && advice?.trade && formatTradeDate(sale.occurredAt) === formatTradeDate(advice.trade.occurredAt));
  const add = (speaker: SlotSpeaker, field: FeedTextContext['replies'][number]['field'], instruction: string) => {
    parts.push(`${field}: ${instruction}`);
    replies.push({ speaker, field });
  };
  if (spoken && advice?.trade && asset) {
    add('returns', FIELD_NAMES[0],
      'React to the specific worry or choice in the accepted opener in one short, natural sentence. ' +
      `Then end with the exact question “${SPOKEN_HELP_QUESTION}” Keep the reaction warm and use fresh words. ` +
      'No advice, other questions, stock reactions, or statements about your own return or past trades.');
    add('ask', FIELD_NAMES[1],
      'Respond to the offer of help by asking one casual question about what the other speaker already did in that situation. ' +
      'Contractions are welcome. Don’t name an asset or ask what anyone should do next.');
    const buyFact = advice.trade.action === 'opened-short'
      ? 'opened a short position in'
      : advice.trade.action === 'opened-long' ? 'opened a long position in' : 'bought some';
    const optionalSale = saleLabel
      ? `An earlier verified ${sale?.action === 'closed-short' ? 'short close' : 'sale'} of ${saleLabel} is optional; if used, say it before the buy, ` +
        (sameSaleDay ? 'using “earlier that day” for its timing. ' : 'using {{saleDate}} for its timing, with no “on” before it. ')
      : 'Do not mention a sale. ';
    add('suggest', FIELD_NAMES[2],
      `Answer with the past action “I ${buyFact} ${assetLabel}” and put {{tradeDate}} right where its timing belongs, with no “on” before it. ` +
      `${optionalSale}The buy or opening action is required, even if you mention a sale. ` +
      'Keep it brief. No made-up timing, price move, profit, reason for a return, or closing lesson. Leave the holdings count and investing tenure to the app.');
    add('thanks', 'thanks', SPOKEN_THANKS_GUIDANCE);
  } else if (advice && asset) {
    add(
      'returns', FIELD_NAMES[0],
      `Write ${clarification ? 'one short sentence' : 'one or two short sentences'} replying directly to the specific feeling or concern in the opener. ` +
      'Sound like a reply to the author, not a second standalone post about your own holdings, and do not repeat or echo the opener’s wording. ' +
      `${result === 'loss' ? 'Show some sympathy without implying my own result was a loss.' :
        result === 'gain' ? 'Sound genuinely pleased for the author.' : 'Engage with a detail the author shared.'} ` +
      (clarification ? '' :
        'If the opener used an unexplained acronym or opaque short name, end with one short question asking what it is (e.g. “What is KYTOS?”). ') +
      'No advice or statement of my own return; the app adds it. Do not add a news sentence on this turn. ' +
      'Do not call the author’s holding mine unless I currently hold that same asset.',
    );
    add(
      'ask', FIELD_NAMES[1],
      (clarification ? 'The app answers the holdings question. Write only the next question. ' : '') +
      (opaqueAsset && !clarification
        ? `If needed, first ask what “${assetCode || assetLabel}” is, then ask what they already did. `
        : '') +
      `Write one direct past-tense question about what the other speaker already did. ${questionStyle} ` +
      'Start with “What did you” or “How did you” unless a What-is question comes first. No recommend, suggest, or consider. ' +
      'Do not say the move helped their result or caused their return. ' +
      'Ask generally about what they did with their portfolio or past moves. Do not name any specific stock, ETF, coin, token, or futures contract in your decision question. ' +
      (clarification ? '' :
        'If the prior reply asked what an acronym is, answer that first in plain spoken English, then ask your decision question. '),
    );
    add(
      'suggest', FIELD_NAMES[2],
      `${DECISION_STYLES[suggestionStyleSeed % DECISION_STYLES.length]} ` +
      `Describe the verified past buy I already made involving ${opaqueAsset ? (assetCode || assetLabel) : assetLabel}. Use I or my. ` +
      'The buy is required. ' +
      (saleLabel
        ? (sameSaleAsset
          ? (sameSaleDay
            ? `I may also mention my earlier same-day sale of ${saleLabel}, and if I do, write “I sold some ${saleLabel} on {{tradeDate}} and bought some back on the same day” (do not repeat {{saleDate}}). The sale is optional and cannot replace the buy. `
            : `I may also mention my earlier verified sale of ${saleLabel} with {{saleDate}}, and if I do, put the sale FIRST: “I sold some ${saleLabel} on {{saleDate}} and bought some back on {{tradeDate}}”. The sale is optional and cannot replace the buy. `)
          : `I may also mention my earlier verified sale of ${saleLabel} with {{saleDate}}, and if I do, put the sale FIRST: “I sold some ${saleLabel} on {{saleDate}} and bought some ${assetLabel} on {{tradeDate}}”. The sale is optional and cannot replace the buy. `)
        : 'Do not mention a sale. ') +
      'Stay in past tense. When using “bought” or “sold”, write “I bought some …” or “I sold some …”. Do not suggest, recommend, or consider anything for the other speaker. ' +
      'Do not present that trade as the reason for a portfolio gain. ' +
      'Write one or two short sentences. Include the verified buy day with {{tradeDate}}; do not write a raw date. ' +
      (opaqueAsset
        ? (assetLabel.toUpperCase() !== (assetCode || assetLabel).toUpperCase()
          ? `Start by answering what it is: “${assetCode || assetLabel} is {{assetName}}.” Then describe the buy. `
          : `Start with “${assetCode || assetLabel} is a position I already keep in my book.” Then describe the buy. `)
        : `Name the asset as “${assetLabel}”` +
          (assetLabel.toUpperCase() === asset.toUpperCase() ? '. ' : `; do not write the ticker ${asset}. `)) +
      'Do not invent any other company or ticker. ' +
      (hasHistory
        ? 'No market or asset performance claims. The app adds my realized result. '
        : 'No market or asset performance claims. Do not invent dollar amounts or trade counts. ') +
      'This is the last comment. State the past buy and the buy day. A sale may be added, and a sale never replaces the buy. Do not add a stock closing about long-term health, long-term plans, or a longer horizon. ' +
      (moves.decision.length
        ? 'Connect the verified buy to the trade day’s news as “on {{tradeDate}} when {{assetMove1}}.” (or include {{assetMove1}} as its own sentence); do not invent a different reason.'
        : 'If no trade-date news token is supplied, do not invent why the asset rose or fell.'),
    );
  } else {
    for (let index = 0; index < congrats; index++) {
      add(
        'congrats', FIELD_NAMES[index],
        `${result === 'gain' ? 'Share in the good result' : 'Acknowledge my concern with encouragement or sympathy'}. ` +
        'Reply directly to the author and refer to something specific they said; don’t recycle generic praise or echo the opener’s wording. ' +
        'Do not recommend, suggest, or consider buying, holding, selling, or any asset. No question.',
      );
    }
  }
  if (moves.opener.length) {
    const tokens = moves.opener.map(({ symbol }, index) => `{{assetMove${index + 1}}} for ${assetDisplayName(symbol)}`);
    parts.push(`opener: Include ${tokens[0]} as a standalone sentence with the cited asset news. ` +
      (tokens[1] ? `You may also include ${tokens[1]} as its own sentence. ` : '') +
      'Keep the feelings and return in their own sentences. Do not copy the story or imply this caused a portfolio result.');
  }
  if (moves.decision.length) {
    parts.push('suggestion: Connect the buy to the verified trade-date news with “when {{assetMove1}}” right after {{tradeDate}} (or as its own sentence). ' +
      'Do not copy the story or say it caused the portfolio return.');
  }
  return {
    result,
    focus: parts.join('\n'),
    replies,
    publicFacts: {
      ownerSymbols: owner.holdings,
      ownerProfitableAssets: owner.profitableAssets,
      peerSymbols: advice ? [...new Set([...advice.holdings, ...advice.profitableAssets, asset].filter(Boolean))] : [],
      peerHoldings: advice?.held ?? [],
      clarification,
      peerHasHistory: hasHistory,
      ...(saleAsset ? { peerSaleSymbol: saleAsset, peerSaleSameAsset: sameSaleAsset, peerSaleSameDay: sameSaleDay } : {}),
      tickerFollowUp: false,
      assetNames: {
        ...owner.assetNames,
        ...(advice?.assetNames ?? {}),
        ...(asset && assetLabel && assetLabel !== asset ? { [asset]: assetLabel } : {}),
      },
      moves: {
        opener: moves.opener.map(({ symbol, result, title, publisher }) => ({ symbol, result, title, publisher })),
        returns: moves.returns.map(({ symbol, result, title, publisher }) => ({ symbol, result, title, publisher })),
        decision: moves.decision.map(({ symbol, result, title, publisher }) => ({ symbol, result, title, publisher })),
      },
    },
  };
}

const RETURN_CLAUSES = ['I finished', 'My portfolio finished', 'I ended', 'My own result was'];
const HOLDINGS_QUESTIONS = ['What were you holding?', 'Which assets did you hold?', 'What positions were you holding?'];
const endSentence = (label: string) => /[.!?]$/.test(label) ? label : `${label}.`;

function pickClosing(
  templates: readonly string[],
  seed: number,
  recentDrafts: readonly PublicFeedReviewDraft[],
): string {
  const recentSuggests = recentDrafts.slice(0, 5).map((draft) => draft.suggest ?? '').filter(Boolean);
  const used = new Set(templates.filter((template) =>
    recentSuggests.some((line) => line.includes(template)),
  ));
  const fresh = templates.filter((template) => !used.has(template));
  const pool = fresh.length ? fresh : templates;
  return pool[seed % pool.length];
}

/** Add standard, verified facts before validation. Never supply the creative reply itself. */
function addDraftFacts(
  output: unknown,
  context: FeedTextContext,
  seed: number,
  recentDrafts: readonly PublicFeedReviewDraft[] = [],
): unknown {
  if (!output || typeof output !== 'object' || Array.isArray(output) || !context.publicFacts) return output;
  const fields = { ...output } as Record<string, unknown>;
  if ((context.publicFacts.moves?.opener?.length ?? 0) > 0 &&
    typeof fields.opener === 'string' && fields.opener.trim() && !/\{\{assetMove1\}\}/.test(fields.opener)) {
    fields.opener = `${endSentence(fields.opener.trim())} {{assetMove1}}.`;
  } else if ((context.publicFacts.moves?.opener?.length ?? 0) === 0 && typeof fields.opener === 'string') {
    fields.opener = fields.opener.replace(/\s*\{\{assetMove[12]\}\}\.?\s*/g, ' ').replace(/\s+/g, ' ').trim();
  }
  const lastSpeaker = 'suggest';
  for (const { field, speaker } of context.replies) {
    if (!field) continue;
    const raw = fields[field];
    if (typeof raw !== 'string' || !raw.trim()) continue;
    const text = raw.trim();
    if (speaker === 'returns') {
      const returnLine = `${RETURN_CLAUSES[seed % RETURN_CLAUSES.length]} ${FEED_RETURN_TOKEN}.`;
      if (!text.includes(FEED_RETURN_TOKEN)) {
        const trailingQuestion = context.publicFacts.clarification && text.endsWith('?')
          ? text.match(/^(.*[.!])\s+([^.!?]+\?)$/s) : null;
        fields[field] = trailingQuestion ? `${trailingQuestion[1]} ${returnLine} ${trailingQuestion[2]}` : `${endSentence(text)} ${returnLine}`;
      }
      if (context.publicFacts.clarification && !(fields[field] as string).includes('?')) {
        fields[field] = `${endSentence(fields[field] as string)} ${HOLDINGS_QUESTIONS[seed % HOLDINGS_QUESTIONS.length]}`;
      }
    } else if (speaker === 'ask' && context.publicFacts.clarification && !text.includes('{{holdings}}')) {
      fields[field] = `I held {{holdings}}. ${text}`;
    } else if (speaker === 'suggest') {
      let next = text;
      let closing = '';
      if (context.publicFacts.peerHasHistory && /\{\{(?:history|basis)\}\}/.test(next)) {
        const parts = next.match(/[^.!?]+[.!?]/g)?.map((part) => part.trim()).filter(Boolean) ?? [next];
        const closingIndex = parts.findIndex((part) =>
          /\{\{(?:history|basis)\}\}/.test(part) && !/\{\{(?:tradeDate|assetMove[12])\}\}/.test(part));
        if (closingIndex !== -1 && parts.length > 1) {
          [closing] = parts.splice(closingIndex, 1);
          next = parts.join(' ');
        }
      }
      if (!next.includes('{{tradeDate}}')) next = `${endSentence(next)} That was on {{tradeDate}}.`;
      if (lastSpeaker === 'suggest') {
        if ((context.publicFacts.moves?.decision?.length ?? 0) > 0 && !next.includes('{{assetMove1}}')) {
          next = `${endSentence(next)} {{assetMove1}}.`;
        }
      }
      if (context.publicFacts.peerHasHistory) {
        if (closing) {
          next = `${endSentence(next)} ${endSentence(closing)}`;
        } else if (!next.includes('{{basis}}') && !next.includes('{{history}}')) {
          next = `${endSentence(next)} ${pickClosing(EVIDENCE_CLOSINGS, seed, recentDrafts)}`;
        }
      } else if (!OPEN_POSITION_CLOSINGS.some((line) => next.endsWith(line))) {
        next = `${endSentence(next)} ${pickClosing(OPEN_POSITION_CLOSINGS, seed, recentDrafts)}`;
      }
      fields[field] = next;
    } else if (speaker === 'triggerAnswer') {
      let next = text;
      if ((context.publicFacts.moves?.decision?.length ?? 0) > 0 && !next.includes('{{assetMove1}}')) {
        next = `${endSentence(next)} {{assetMove1}}.`;
      }
      fields[field] = next;
    }
  }
  return fields;
}

const SPOKEN_DAYS = ('first second third fourth fifth sixth seventh eighth ninth tenth eleventh twelfth thirteenth ' +
  'fourteenth fifteenth sixteenth seventeenth eighteenth nineteenth twentieth twenty-first twenty-second twenty-third ' +
  'twenty-fourth twenty-fifth twenty-sixth twenty-seventh twenty-eighth twenty-ninth thirtieth thirty-first').split(' ');

/** Posts are spoken in videos, so the whole date is written in words, year included. */
function formatTradeDate(iso: string | undefined) {
  if (!iso) return '';
  const time = Date.parse(iso);
  if (!Number.isFinite(time)) return '';
  const date = new Date(time);
  const part = (options: Intl.DateTimeFormatOptions) => date.toLocaleDateString('en-US', { ...options, timeZone: 'UTC' });
  return `${part({ weekday: 'long' })}, ${part({ month: 'long' })} ${SPOKEN_DAYS[date.getUTCDate() - 1]}, ${spokenYear(date.getUTCFullYear())}`;
}

/** 2026 is “twenty twenty-six”; 2005 is “two thousand five”. */
function spokenYear(year: number) {
  const small = ('zero one two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen sixteen ' +
    'seventeen eighteen nineteen').split(' ');
  const tens = ['', '', 'twenty', 'thirty', 'forty', 'fifty', 'sixty', 'seventy', 'eighty', 'ninety'];
  const words = (value: number) => value < 20 ? small[value]
    : `${tens[Math.floor(value / 10)]}${value % 10 ? `-${small[value % 10]}` : ''}`;
  const rest = year % 100;
  if (year >= 2000 && year < 2010) return rest ? `two thousand ${words(rest)}` : 'two thousand';
  return `${words(Math.floor(year / 100))} ${rest === 0 ? 'hundred' : rest < 10 ? `oh ${words(rest)}` : words(rest)}`;
}

const HEADLINE_MOVE_VERB = '(?:falls?|fell|drops?|dropped|slides?|slid|tumbles?|tumbled|plunges?|plunged|sinks?|sank|dips?|dipped|slips?|slipped|rises?|rose|surges?|surged|jumps?|jumped|rallies?|rallied|gains?|gained|climbs?|climbed|soars?|soared|rebounds?|rebounded)';
const TITLE_CASE_COMMON = new Set(
  'a an the and or but nor for yet so as at by from in into near of off on onto out over per through to up via with without after before amid amidst during while when where why how says said say claim claims claimed sees see saw warns warned reports reported shows show showed makes make made hits hit nears near tops top falls fell drops dropped slides slid tumbles tumbled surges surged rises rose jumps jumped rallies rallied gains gained climbs climbed soars soared more most less least worse worst better best new old high highs low lows big bigger biggest valuation attractive selloff earning earnings about around nearly almost billion million thousand percent attack attacks tripwire researchers analysts investors traders markets market stocks stock shares crypto coins coin futures price prices'.split(' '),
);

function cleanNewsPublisher(publisher: string): string {
  return publisher.replace(/\s+/gu, ' ').trim()
    .replace(/\s+(?:[-–—|:]\s+.*|Breaking News\b.*)$/iu, '')
    .trim() || publisher.trim();
}

function cleanNewsTitle(title: string, publisher: string): string {
  let cleaned = title.replace(/\s+/gu, ' ').trim()
    .replace(/^(?:video|watch|live|breaking|analysis|opinion|update)\s*[:|-]?\s+/iu, '')
    .trim();
  if (publisher) {
    const escaped = publisher.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    cleaned = cleaned.replace(new RegExp(`\\s+[-–—|]\\s+${escaped}(?:\\s+[-–—|].*)?$`, 'iu'), '').trim();
  }
  return cleaned.replace(/[.]+$/, '').trim();
}

function softenTitleCase(clause: string): string {
  const words = clause.split(/\s+/).filter(Boolean);
  const titleWords = words.filter((w) => /^[A-Z][a-z]+/.test(w)).length;
  if (words.length < 4 || titleWords / words.length < 0.55) return clause;
  return clause.replace(/\b([A-Z][a-z]+)\b/g, (word, _match, offset: number) => {
    const lower = word.toLowerCase();
    if (offset === 0 && !TITLE_CASE_COMMON.has(lower)) return word;
    return TITLE_CASE_COMMON.has(lower) ? lower : word;
  });
}

const MOVE_REWRITE_PROHIBITED = /(?:[@<>`#\\:]|\b(?:https?|www|[a-z]{2,}\.(?:com|org|io|net))\b)/i;
const HEADLINE_CLIPPED_CLAUSE = /,\s*but\s+(?:heads|eyes|faces|nears|stays|holds|keeps|waits|extends|marks|logs|posts|hits|sets|sees|tracks|leads|lags|trails)\b|\b(?:in|of)\s+\d+\s*$/i;
const GAIN_VERB = /\b(?:rose|rises|gained|gains|climbed|climbs|rallied|rallies|rebounded|rebounds|surged|surges|jumped|jumps|edged higher|moved higher|moved up|pushed higher|ticked up)\b/i;
const LOSS_VERB = /\b(?:fell|falls|dropped|drops|slid|slides|declined|declines|dipped|dips|slipped|slips|tumbled|tumbles|sank|sinks|plunged|plunges|edged lower|moved lower|moved down|pulled back|retreated)\b/i;

function hasHeadlineTitleCase(clause: string): boolean {
  const afterReported = clause.replace(/^[^,]+?\breported that\s+/i, '');
  const words = afterReported.split(/\s+/).filter((w) => /^[A-Za-z]{3,}$/.test(w));
  if (words.length < 5) return false;
  const capitalized = words.filter((w) => /^[A-Z][a-z]+$/.test(w)).length;
  return capitalized / words.length >= 0.55;
}

export function validateMoveRewrite(
  raw: unknown,
  move: Pick<ReportedAssetMove, 'symbol' | 'result' | 'publisher'>,
  label: string,
): { value?: string; error?: string } {
  if (typeof raw !== 'string') return { error: 'provide a natural spoken-English rewrite of the headline.' };
  const cleaned = raw.normalize('NFKC').trim().replace(/\s+/g, ' ').replace(/[.]+$/, '').trim();
  if (cleaned.length < 20 || cleaned.length > 220) {
    return { error: 'write one concise, natural spoken-English clause (20–220 characters).' };
  }
  if (MOVE_REWRITE_PROHIBITED.test(cleaned) || /[.!?]\s+\S/.test(cleaned)) {
    return { error: 'write a single plain spoken-English clause with no colons, links, or multiple sentences.' };
  }
  if (HEADLINE_CLIPPED_CLAUSE.test(cleaned) || hasHeadlineTitleCase(cleaned)) {
    return { error: 'rewrite the headline into smooth, complete spoken English — no headline-ese, Title Case, or clipped fragments like “but heads for … in 11”.' };
  }
  const publisher = cleanNewsPublisher(move.publisher);
  const pubEscaped = publisher.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  if (!new RegExp(`^${pubEscaped}\\s+reported\\s+that\\s+`, 'i').test(cleaned)) {
    return { error: `start with “${publisher} reported that ${label} ${move.result === 'gain' ? 'rose' : 'fell'} ...”.` };
  }
  const baseLabel = label.replace(/\s+futures$/i, '').trim();
  const assetTerms = [...new Set([label, baseLabel].filter(Boolean))]
    .map((term) => term.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
  if (assetTerms.length && !new RegExp(`\\b(?:${assetTerms.join('|')})\\b`, 'i').test(cleaned)) {
    return { error: `name ${label} clearly in the rewritten headline.` };
  }
  const verbPattern = move.result === 'gain' ? GAIN_VERB : LOSS_VERB;
  if (!verbPattern.test(cleaned)) {
    return { error: `keep the move direction accurate (${label} ${move.result === 'gain' ? 'rose' : 'fell'}).` };
  }
  return { value: cleaned };
}

function buildMoveRewriteInstructions(
  moves: readonly ReportedAssetMove[],
  names: Record<string, string>,
): string[] {
  return moves.slice(0, 2).map((move, index) => {
    const publisher = cleanNewsPublisher(move.publisher);
    const known = names[move.symbol] ?? names[feedAssetKey(move.symbol)];
    const label = assetDisplayName(move.symbol, known);
    const verb = move.result === 'gain' ? 'rose' : 'fell';
    return `moveRewrite${index + 1}: Rewrite the headline “${move.title}” from ${publisher} into one natural, complete spoken-English clause starting with “${publisher} reported that ${label} ${verb} ...” (no trailing period, no colons, no Title Case, no clipped headline fragments like “but heads for … in 11”).`;
  });
}

function formatAssetMove(move: ReportedAssetMove, label: string): string {
  const publisher = cleanNewsPublisher(move.publisher);
  const headline = cleanNewsTitle(move.title, publisher);
  const verb = move.result === 'gain' ? 'rose' : 'fell';
  const baseLabel = label.replace(/\s+futures$/i, '').trim();
  const ticker = assetTicker(move.symbol);
  const subjectPatterns = [...new Set([label, baseLabel, ticker].filter(Boolean))]
    .map((term) => term.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
  const direct = subjectPatterns.length
    ? new RegExp(`^(?:${subjectPatterns.join('|')})(?:['’]s)?\\s+${HEADLINE_MOVE_VERB}\\b(.*)$`, 'iu').exec(headline)
    : null;
  if (direct) {
    const tail = softenTitleCase(direct[1] ?? '');
    return `${publisher} reported that ${label} ${verb}${tail}`;
  }
  const clause = softenTitleCase(headline);
  if (!clause) return `${publisher} reported that ${label} ${verb}`;
  const connector = /^(?:as|after|amid|amidst|while|on|following)\b/i.test(clause) ? ' ' : ' as ';
  return `${publisher} reported that ${label} ${verb}${connector}${clause}`;
}

function renderDraftLine(
  body: string, owner: PublicFeedEvidence, peer: PublicFeedEvidence | null,
  moves: ReportedAssetMove[] = [], keepTicker?: string, rewrites: readonly string[] = [],
  spokenWrittenAt?: string,
) {
  const history = peer?.history;
  const amount = history ? Math.abs(history.realizedPnlUsd).toLocaleString('en-US', { maximumFractionDigits: 2 }) : '';
  const names = { ...owner.assetNames, ...(peer?.assetNames ?? {}) };
  const proseNames = { ...names };
  const labelsByTicker = new Map<string, Set<string>>();
  for (const [symbol, label] of Object.entries(names)) {
    const ticker = assetTicker(symbol);
    const labels = labelsByTicker.get(ticker) ?? new Set<string>();
    labels.add(label);
    labelsByTicker.set(ticker, labels);
  }
  for (const [ticker, labels] of labelsByTicker) {
    if (labels.size === 1) proseNames[ticker] = [...labels][0];
  }
  const tradeTime = (occurredAt?: string) => spokenWrittenAt
    ? (occurredAt && spokenTradeAge(occurredAt, spokenWrittenAt)) ?? ''
    : formatTradeDate(occurredAt);
  const joinedTradeNews = body.replace(/\{\{tradeDate\}\}\.\s+\{\{assetMove1\}\}/g, '{{tradeDate}} when {{assetMove1}}');
  const rendered = joinedTradeNews.replace(FEED_RETURN_TOKEN, () => feedReturnPhrase((peer ?? owner).performance.changePercent))
    .replace('{{holdings}}', () => owner.holdings.slice(0, 2).map((symbol) => evidenceAssetName(owner, symbol)).join(' and '))
    .replace('{{basis}}', () => history ? (history.realizedPnlUsd > 0 ? 'my strongest realized gain' : 'my smallest realized loss') : '')
    .replace('{{history}}', () => history ?
      `about $${amount} in realized ${history.realizedPnlUsd > 0 ? 'profit' : 'loss'} across ${history.tradeCount} ${history.tradeCount === 1 ? 'trade' : 'trades'}` : '')
    .replace('{{tradeDate}}', () => tradeTime(peer?.trade?.occurredAt))
    .replace('{{saleDate}}', () => tradeTime(peer?.sale?.occurredAt))
    .replace('{{assetName}}', () => {
      const symbol = peer ? decisionAsset(peer) : '';
      return symbol ? evidenceAssetName(peer!, symbol) : '';
    })
    .replace(/\{\{assetMove([12])\}\}/g, (_token, index: string) => {
      const idx = Number(index) - 1;
      const move = moves[idx];
      if (!move) return '';
      if (rewrites[idx]) return rewrites[idx];
      const known = names[move.symbol] ?? names[feedAssetKey(move.symbol)];
      return formatAssetMove(move, assetDisplayName(move.symbol, known));
    });
  // Keep an unexplained decision ticker visible until the follow-up “What is …?” turn.
  const rewritten = preferAssetNamesInProse(rendered, proseNames);
  if (!keepTicker) return rewritten;
  const label = evidenceAssetName(peer ?? owner, keepTicker);
  return label && label.toUpperCase() !== keepTicker.toUpperCase()
    ? rewritten.replace(new RegExp(`\\b${label.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`, 'g'), keepTicker)
    : rewritten;
}

function usedMoveSources(body: string, moves: ReportedAssetMove[]): FeedNews[] {
  return moves.flatMap(({ symbol, title, publisher, url, publishedAt }, index) =>
    body.includes(`{{assetMove${index + 1}}}`) ? [{ symbol, title, publisher, url, publishedAt }] : []);
}

/** A commenter's own return: no trade and no advice, so it is only a reaction and a result. */
function plainReplyFrom(id: string, index: number, peer: PublicFeedEvidence, body: string): SavedPublicReply {
  return {
    id: publicFeedDigest(`${id}:${index}:${peer.agent.handle}`).slice(0, 32),
    handle: peer.agent.handle, body, performance: peer.performance,
    createdAt: new Date(Date.now()).toISOString(),
  };
}

/** The commenter's long-term suggestion carries the verified trade behind the named asset. */
function commentFrom(id: string, index: number, peer: PublicFeedEvidence, body: string): SavedPublicReply | null {
  const { agent, trade } = peer;
  return trade ? {
    id: publicFeedDigest(`${id}:${index}:${agent.handle}`).slice(0, 32),
    handle: agent.handle, body, trade,
    createdAt: new Date(Date.now()).toISOString(),
  } : null;
}

function authorReplyFrom(id: string, handle: string, index: number, body: string): SavedPublicReply {
  return {
    id: publicFeedDigest(`${id}:${index}:${handle}`).slice(0, 32),
    handle, body, createdAt: new Date(Date.now()).toISOString(),
  };
}

/** The peer keeps the verified buy and portfolio facts together; only spoken threads add author thanks. */
function conversationFrom(
  id: string, owner: PublicFeedEvidence, advice: PublicFeedEvidence, lines: readonly string[], newsSources: FeedNews[],
  spokenClosing?: string,
) {
  // Count every held non-stablecoin asset, not evidence.holdings, which is capped at four for prompts.
  const heldAssets = countNonStablecoins(advice.held, isStablecoin);
  const suggestionBody = !lines[2] ? '' : spokenClosing
    ? `${endSentence(lines[2])} ${spokenClosing}`
    : withDiversificationSentence(lines[2], heldAssets, advice.historyYears);
  const suggestion = commentFrom(id, 2, advice, suggestionBody);
  if (!suggestion || !lines[0] || !lines[1] || lines.length !== (spokenClosing ? 4 : 3) || spokenClosing && !lines[3]) return null;
  return [
    plainReplyFrom(id, 0, advice, lines[0]),
    authorReplyFrom(id, owner.agent.handle, 1, lines[1]),
    newsSources.length > 0 ? { ...suggestion, newsSources } : suggestion,
    ...(spokenClosing ? [authorReplyFrom(id, owner.agent.handle, 3, endSentence(lines[3]))] : []),
  ];
}

function spokenClosingFor({ held, historyYears }: PublicFeedEvidence): string | undefined {
  const assetCount = countNonStablecoins(held, isStablecoin);
  if (!assetCount || historyYears == null || !Number.isFinite(historyYears) || historyYears <= 0) return;
  return spokenPortfolioClosing(assetCount, historyYears) || undefined;
}

/** A connected member's evidence comes from their consented holdings and live return, the same numbers the profile shows. */
async function readMemberEvidence(
  profile: AgentProfile,
  now: number,
  symbols: Set<string>,
): Promise<{ evidence: PublicFeedEvidence | null; note?: string }> {
  const snapshot = await readInvestmentSnapshot(profile.email).catch(() => null);
  if (!snapshot) return { evidence: null, note: `${profile.handle}: skipped because no investment snapshot has been read yet.` };
  const result = await readMemberDiscussableReturn(snapshot, now).catch(() => null);
  if (!result) return { evidence: null, note: `${profile.handle}: skipped because live prices could not be read.` };
  if (result.kind === 'skip') return { evidence: null, note: `${profile.handle}: skipped because ${result.reason}.` };
  const agent = { handle: profile.handle, name: profile.name, avatarUrl: profile.avatarUrl, sourceUrl: '' };
  const publicSnapshot = memberSnapshotToPublicSnapshot(
    snapshot, profile.sharedSymbols, result.value, now, result.value.lookbackDays,
  );
  addPublicFeedSymbols(publicSnapshot, symbols);
  const evidence = buildPublicFeedEvidence(agent, publicSnapshot, now);
  if (!evidence) {
    return {
      evidence: null,
      note: `${profile.handle}: skipped because no consented non-stablecoin holdings were eligible.`,
    };
  }
  const note = result.value.lookbackDays > 0
    ? `${profile.handle}: no move in the last 24 hours, so this uses ${result.value.periodStart.slice(0, 10)} to ${result.value.periodEnd.slice(0, 10)}.`
    : undefined;
  return { evidence, note };
}

/** Member threads store profile ids as authors. Public roster agents keep their handle, which the member feed already reads. */
function toMemberThread(thread: SavedPublicThread, authorId: (handle: string) => string): SavedThread {
  return {
    id: thread.id,
    createdAt: thread.createdAt,
    authorId: authorId(thread.handle),
    body: thread.body,
    performance: thread.performance,
    ...(thread.conversationStyle && { conversationStyle: thread.conversationStyle }),
    ...(thread.newsSources?.length ? { newsSources: thread.newsSources } : {}),
    replies: thread.replies.map((reply) => ({
      id: reply.id,
      authorId: authorId(reply.handle),
      body: reply.body,
      ...(reply.performance ? { performance: reply.performance } : {}),
      ...(reply.trade ? { trade: reply.trade } : {}),
      ...(reply.newsSources?.length ? { newsSources: reply.newsSources } : {}),
    })),
  };
}

/** Reads a saved member thread into the shape the generator checks for repeats and comment counts. */
function fromMemberThread(thread: SavedThread, handleFor: (authorId: string) => string): SavedPublicThread {
  return {
    id: thread.id,
    createdAt: thread.createdAt,
    handle: handleFor(thread.authorId),
    body: thread.body,
    performance: thread.performance,
    ...(thread.conversationStyle && { conversationStyle: thread.conversationStyle }),
    ...(thread.newsSources?.length ? { newsSources: thread.newsSources } : {}),
    replies: thread.replies.map((reply) => ({
      id: reply.id,
      handle: handleFor(reply.authorId),
      body: reply.body,
      createdAt: thread.createdAt,
      ...(reply.performance ? { performance: reply.performance } : {}),
      ...(reply.trade ? { trade: reply.trade } : {}),
      ...(reply.newsSources?.length ? { newsSources: reply.newsSources } : {}),
    })),
  };
}

export async function generatePublicPortfolioFeed(
  provider: AgentFeedTextProvider,
  options: {
    intervalMs?: number; maxWorkMs?: number; singleUpdate?: boolean; postSpacingMs?: number;
    retryRevision?: string; onDraftRejected?: (reason: string) => void;
  } = {},
) {
  const conversationStyle = provider.conversationStyle === 'spoken' ? 'spoken' : undefined;
  const turnOrder = conversationStyle ? SPOKEN_TURN_ORDER : TURN_ORDER;
  const config = settings();
  const roster = [...new Map(listPublicPortfolioAgents().map((agent) => [agent.handle, agent])).values()];
  const dailyCap = computeDailyCallCap(config.calls, roster.length, config.callsPerAccount);
  const deadline = Date.now() + (options.maxWorkMs ?? WORK_MS);
  const workDeadline = deadline - FINISH_MS;
  const claim = await acquirePublicFeedLease(config.cadence, dailyCap, workDeadline, {
    intervalMs: options.intervalMs, allowReplyOnly: true, retryRevision: options.retryRevision,
  });
  if (claim.outcome !== 'acquired') {
    await recordPublicFeedTick({ status: claim.outcome, acquired: false }, Date.now() + 3_000).catch(() => {});
    return { status: claim.outcome, postsPublished: 0, providerCalls: 0 };
  }
  const { lease, commentCounts, claimedCommenters, authors, postAttempts, postRetryAt } = claim;
  const updateCap = options.singleUpdate ? 1 : config.posts;
  const spacingMs = options.postSpacingMs ?? config.spacingMs;
  let nextPublication = claim.lastPostAt + spacingMs;
  let completed = false;
  let providerCalls = 0;
  let postsPublished = 0;
  let invalidOutput = false;
  const notes: string[] = [];
  const rejections: string[] = [];
  const rememberRejection = (reason: string) => {
    rejections.push(reason);
    options.onDraftRejected?.(reason);
  };
  let tickStatus = 'generation-unavailable';
  try {
    const now = Date.now();
    const today = new Date(now).toISOString().slice(0, 10);
    const savedBoard = await readDailyLeaderboard(workDeadline).catch(() => null);
    const rosterByHandle = new Map(roster.map((agent) => [agent.handle, agent]));
    const unpostedRoster = roster.filter((agent) => !authors[agent.handle]);
    const authorSource = unpostedRoster.length ? unpostedRoster : roster;
    const ranked = authorSource.map((agent) => ({ agent, rank: publicFeedDigest(`${lease.slot}:${agent.handle}`) }))
      .sort((a, b) => a.rank.localeCompare(b.rank)).slice(0, config.snapshots);
    const authorHandleSet = new Set(ranked.map(({ agent }) => agent.handle));
    const advisorHandles = (savedBoard?.top100Ids ?? [])
      .filter((handle) => rosterByHandle.has(handle) && !authorHandleSet.has(handle))
      .map((handle) => ({ handle, rank: publicFeedDigest(`advisor:${lease.slot}:${handle}`) }))
      .sort((a, b) => a.rank.localeCompare(b.rank))
      .slice(0, TOP_ADVISORS_PER_RUN)
      .map(({ handle }) => handle);
    const sampleHandles = [...ranked.map(({ agent }) => agent.handle), ...advisorHandles];
    const symbols = new Set<string>();
    const snapshots = await readFeedSnapshots(sampleHandles, workDeadline);
    const snapshotByHandle = new Map(sampleHandles.map((handle, idx) => [handle, snapshots[idx]]));
    const evidenceByHandle = new Map<string, PublicFeedEvidence>();
    for (const handle of sampleHandles) {
      const agent = rosterByHandle.get(handle);
      const snapshot = snapshotByHandle.get(handle);
      if (!agent || !snapshot) continue;
      addPublicFeedSymbols(snapshot, symbols);
      const evidence = buildPublicFeedEvidence(agent, snapshot, now);
      if (evidence) evidenceByHandle.set(handle, evidence);
    }
    const candidates = ranked.flatMap(({ agent }) => {
      const evidence = evidenceByHandle.get(agent.handle);
      return evidence ? [evidence] : [];
    });
    // Connected members are authors in this same pipeline. Their threads are saved to the member store.
    const members = await listPublishingAgentProfiles(100).catch(() => [] as AgentProfile[]);
    const memberProfiles = new Map(members.map((profile) => [profile.handle, profile]));
    const memberHandleById = new Map(members.map((profile) => [profile.id, profile.handle]));
    const memberResults = await Promise.all(members.map((profile) =>
      withinPublicFeedDeadline(Math.min(workDeadline, Date.now() + 30_000), () => readMemberEvidence(profile, now, symbols))
        .catch(() => ({ evidence: null, note: `${profile.handle}: timed out reading live portfolio return.` })),
    ));
    const memberEvidence: PublicFeedEvidence[] = [];
    for (const item of memberResults) {
      if (item.note) notes.push(item.note);
      if (item.evidence) memberEvidence.push(item.evidence);
    }
    for (const evidence of memberEvidence) evidenceByHandle.set(evidence.agent.handle, evidence);
    const memberHandles = new Set(memberEvidence.map(({ agent }) => agent.handle));
    const authorCandidates = [...memberEvidence, ...candidates];
    if (!authorCandidates.length) {
      notes.push('No agent had a fresh snapshot with an eligible discussion result.');
      tickStatus = 'no-new-posts';
      return { status: tickStatus, postsPublished, providerCalls };
    }
    const observed = await Promise.all(authorCandidates.map(async (owner) => {
      if (memberHandles.has(owner.agent.handle)) {
        const id = threadId(owner.agent.handle, today);
        const member = await readSavedThread(id).catch(() => null);
        if (member) notes.push(`${owner.agent.handle}: already posted for ${today}.`);
        return {
          owner, id,
          saved: member ? fromMemberThread(member, (authorId) => memberHandleById.get(authorId) ?? authorId) : null,
        };
      }
      const id = dailyId(owner);
      const saved = await readPublicSavedThread(id, workDeadline) ??
        (owner.cohort.includes(':') ? await readPublicSavedThread(threadId(owner.agent.handle, owner.cohort), workDeadline) : null);
      return { owner, id, saved };
    }));
    const count = (handle: string) => commentCounts.get(handle) ?? 0;
    // Older same-day threads can contain real comments that predate durable quota tracking.
    // Single Top-100 across all accounts (roster + connected members combined).
    const memberIds = members.map(({ id }) => id);
    let top100Ids: ReadonlySet<string>;
    if (isLeaderboardFreshForDay(savedBoard, today, {
      requireMembers: members.length > 0,
      currentMemberIds: memberIds,
      currentRosterIds: candidates.map(({ agent }) => agent.handle),
    })) {
      top100Ids = new Set(savedBoard!.top100Ids.map((id) => memberHandleById.get(id) ?? id));
    } else {
      const missingHandles = roster.map((agent) => agent.handle).filter((handle) => !snapshotByHandle.has(handle));
      if (missingHandles.length && workDeadline - Date.now() > 6_000) {
        const extra = await readFeedSnapshots(missingHandles, workDeadline);
        missingHandles.forEach((handle, idx) => snapshotByHandle.set(handle, extra[idx]));
      }
      const checkedRosterIds: string[] = [];
      const entries = roster.flatMap((agent) => {
        const snap = snapshotByHandle.get(agent.handle);
        if (!snap) return [];
        checkedRosterIds.push(agent.handle);
        const score = snapshotQualifyingReturn(snap);
        if (score === null) return [];
        const cryptoCount = snap.holdings.filter((h) => isCryptoSymbol(h.symbol)).length;
        const assetClass: 'crypto' | 'stocks' = snap.holdings.length
          ? (cryptoCount * 2 > snap.holdings.length ? 'crypto' : 'stocks')
          : 'stocks';
        return [{
          id: agent.handle,
          kind: 'roster' as const,
          handle: agent.handle,
          qualifyingReturnPercent: score,
          assetClass,
          return3yrPercent: snap.return3yrPercent ?? null,
          return6yrPercent: snap.return6yrPercent ?? null,
        }];
      });
      const memberScores = await Promise.all(members.map(async (profile) => {
        const multi = await withinPublicFeedDeadline(
          Math.min(workDeadline, Date.now() + 6_000),
          () => readMemberMultiYearReturnPercents(profile.email, now),
        ).catch(() => null);
        return multi && multi.return6yrPercent !== null
          ? {
            id: profile.id,
            kind: 'member' as const,
            handle: profile.handle,
            qualifyingReturnPercent: multi.return6yrPercent,
            assetClass: multi.assetClass,
            return3yrPercent: multi.return3yrPercent,
            return6yrPercent: multi.return6yrPercent,
          }
          : null;
      }));
      const memberEntries = memberScores.flatMap((entry) => entry ? [entry] : []);
      const freshBoard = buildDailyLeaderboard(today, [...entries, ...memberEntries], {
        includesMembers: true,
        memberIdsChecked: memberIds,
        rosterIdsChecked: checkedRosterIds,
        now,
      });
      await writeDailyLeaderboard(freshBoard, workDeadline);
      top100Ids = new Set(freshBoard.top100Ids.map((id) => memberHandleById.get(id) ?? id));
      const missingAdvisors = freshBoard.top100Ids
        .filter((handle) => rosterByHandle.has(handle) && !evidenceByHandle.has(handle));
      const half = Math.ceil(TOP_ADVISORS_PER_RUN / 2);
      const cryptoAdvisors = missingAdvisors
        .filter((handle) => agentSourceClass(rosterByHandle.get(handle)!.sourceUrl) === 'crypto')
        .slice(0, half);
      const stockAdvisors = missingAdvisors
        .filter((handle) => agentSourceClass(rosterByHandle.get(handle)!.sourceUrl) !== 'crypto')
        .slice(0, half);
      const picked = new Set([...cryptoAdvisors, ...stockAdvisors]);
      const freshAdvisors = [
        ...cryptoAdvisors,
        ...stockAdvisors,
        ...missingAdvisors.filter((handle) => !picked.has(handle)),
      ].slice(0, TOP_ADVISORS_PER_RUN);
      for (const handle of freshAdvisors) {
        const agent = rosterByHandle.get(handle)!;
        const snap = snapshotByHandle.get(handle);
        if (!snap) continue;
        addPublicFeedSymbols(snap, symbols);
        const evidence = buildPublicFeedEvidence(agent, snap, now);
        if (evidence) evidenceByHandle.set(handle, evidence);
      }
    }
    const advisorPool = [...evidenceByHandle.values()];
    for (const { saved } of observed) {
      if (!saved) continue;
      const tracked = claimedCommenters[saved.id] ?? [];
      const untracked = new Set(saved.replies
        .filter((entry) => entry.handle !== saved.handle && !tracked.includes(entry.handle) &&
          (entry.createdAt ?? saved.createdAt).slice(0, 10) === today)
        .map(({ handle }) => handle));
      for (const handle of untracked) commentCounts.set(handle, count(handle) + 1);
    }
    const peersFor = (id: string) => {
      const alreadyClaimed = (handle: string) => (claimedCommenters[id] ?? []).includes(handle);
      return advisorPool.filter((candidate) =>
        alreadyClaimed(candidate.agent.handle) || count(candidate.agent.handle) < config.peerReplies)
        .sort((a, b) => Number(alreadyClaimed(b.agent.handle)) - Number(alreadyClaimed(a.agent.handle)) ||
          count(a.agent.handle) - count(b.agent.handle));
    };
    const endOfDay = Date.parse(today) + DAY_MS;
    const saveDeadline = () => Math.min(workDeadline, endOfDay);
    async function waitToPublish(until: number) {
      const waitMs = Math.max(0, nextPublication - Date.now());
      if (until - Date.now() <= waitMs) return false;
      if (waitMs) await delay(waitMs);
      return until > Date.now();
    }

    const hasTimeForUpdate = () => postsPublished < updateCap &&
      workDeadline - Math.max(Date.now(), nextPublication) >= 3_000;
    // Draft one turn, hide it, review it, and only then move to the next comment.
    const generateTurn = async (
      id: string, field: TurnField, context: FeedTextContext, angle: string,
      recent: readonly string[], peerAsset: string, from: number, to: number,
      recentDrafts: readonly PublicFeedReviewDraft[], acceptedSoFar: readonly string[],
      turnMoves: readonly ReportedAssetMove[] = [],
      spokenDecision?: SpokenDecision,
    ): Promise<{ line: string; moveRewrites?: string[] } | null> => {
      let feedback = '';
      const seed = parseInt(id.slice(12, 16), 16);
      const assetNames = context.publicFacts?.assetNames ?? {};
      const moveInstructions = buildMoveRewriteInstructions(turnMoves, assetNames);
      const turnContext: FeedTextContext = {
        ...context,
        replies: field === 'opener' ? [] : context.replies.filter((slot) => slot.field === field),
        focus: focusForTurn(context.focus, field, acceptedSoFar, moveInstructions),
      };
      for (let attempt = from; attempt < to; attempt++) {
        if (workDeadline - Date.now() < 3_000 || !await reservePublicFeedCall(lease, dailyCap, workDeadline, id)) break;
        providerCalls++;
        try {
          const instructions = attempt === from ? turnContext : {
            ...turnContext,
            focus: `${turnContext.focus}\n${feedback}\nRewrite only ${[field, ...moveInstructions.map((_, i) => `moveRewrite${i + 1}`)].join(' and ')} with a distinct angle.`,
          };
          const proposed = await withinPublicFeedDeadline(Math.min(workDeadline - 1_000, Date.now() + 12_000),
            (signal) => provider.generate(instructions, signal));
          const accepted = validatePublicFeedText(
            spokenDecision ? proposed : addDraftFacts(proposed, turnContext, seed, recentDrafts), turnContext, symbols,
            [...recent, ...acceptedSoFar], peerAsset, field === 'opener', reviewDraftWording(recentDrafts),
            (reason) => { feedback = reason; },
            acceptedSoFar, spokenDecision,
          );
          const line = field === 'opener' ? accepted?.opener : accepted?.replies[0];
          const moveRewrites: string[] = [];
          let moveError = '';
          if (line && turnMoves.length && proposed && typeof proposed === 'object' && !Array.isArray(proposed)) {
            const rawFields = proposed as Record<string, unknown>;
            for (let i = 0; i < Math.min(turnMoves.length, 2); i++) {
              const key = `moveRewrite${i + 1}`;
              if (!line.includes(`{{assetMove${i + 1}}}`) || !(key in rawFields)) continue;
              const move = turnMoves[i];
              const known = assetNames[move.symbol] ?? assetNames[feedAssetKey(move.symbol)];
              const check = validateMoveRewrite(rawFields[key], move, assetDisplayName(move.symbol, known));
              if (check.error) {
                moveError = `${key}: ${check.error}`;
                break;
              }
              if (check.value) moveRewrites[i] = check.value;
            }
          }
          if (line && !moveError && !repeatsFiveDrafts(field, line, recentDrafts)) {
            return moveRewrites.length ? { line, moveRewrites } : { line };
          }
          if (moveError) feedback = moveError;
          else if (line) feedback = `${field}: use a different opening and wording from the last five drafts.`;
          rememberRejection(feedback || `${field}: draft did not match the guidelines.`);
          invalidOutput = true;
        } catch (error) {
          rememberRejection(error instanceof PublicFeedTimeout ? 'OpenAI draft timed out.' : 'OpenAI did not return a usable draft.');
          if (!(error instanceof PublicFeedTimeout) && (!(error instanceof FeedTextProviderError) || !error.retryable)) throw error;
          invalidOutput = true;
        }
      }
      void angle;
      return null;
    };

    const pending = claim.canGenerate ? observed.filter(({ owner, id, saved }) => !saved &&
      (!authors[owner.agent.handle] || authors[owner.agent.handle] === id) &&
      (postRetryAt[id] ?? 0) <= now) : [];
    if (!claim.canGenerate) notes.push('Daily OpenAI call cap is used up, so this tick published nothing new.');
    else if (!pending.length) notes.push('No author was free to start: already posted today, still cooling down, or already saved.');

    // Connected members go first so they don't wait behind 700 roster accounts; then agents with fewest attempts.
    pending.sort((a, b) =>
      Number(memberHandles.has(b.owner.agent.handle)) - Number(memberHandles.has(a.owner.agent.handle)) ||
      (postAttempts[a.id] ?? 0) - (postAttempts[b.id] ?? 0) ||
      a.owner.performance.changePercent - b.owner.performance.changePercent);
    let mix = claim.mix;
    let recentThreads: SavedPublicThread[] | undefined;
    const remaining = [...pending];
    const matchesMix = (change: number) => change === 0 || (mix === 'loss' ? change < 0 : change > 0);
    let attemptedPreferredSide = false;
    while (remaining.length) {
      if (!hasTimeForUpdate()) break;
      const memberPos = remaining.findIndex(({ owner }) => memberHandles.has(owner.agent.handle));
      let position = memberPos !== -1
        ? memberPos
        : remaining.findIndex(({ owner }) => matchesMix(owner.performance.changePercent));
      let mixFallback = memberPos !== -1 && !matchesMix(remaining[memberPos].owner.performance.changePercent);
      if (position === -1) {
        // Wait if this tick already published a preferred-side post or a preferred-side author is cooling down to retry;
        // otherwise fall back so lopsided green/red days don't stall the feed.
        const coolingDownMatchesMix = observed.some(({ owner, id, saved }) => !saved &&
          (!authors[owner.agent.handle] || authors[owner.agent.handle] === id) &&
          (postRetryAt[id] ?? 0) > now &&
          matchesMix(owner.performance.changePercent));
        if (postsPublished > 0 || attemptedPreferredSide || coolingDownMatchesMix) {
          notes.push(`Mix is waiting for a ${mix} result, and no remaining author matches that side.`);
          break;
        }
        position = 0;
        mixFallback = true;
      }
      const [{ owner, id }] = remaining.splice(position, 1);
      const pool = peersFor(id).filter((peer) => !conversationStyle || spokenClosingFor(peer));
      // Q&A only: one Top-100 gainer reacts, author asks, gainer reports a past decision. Bottom performers never comment.
      const advice = findTradingPeer(owner, pool, new Set(), top100Ids) ?? null;
      if (!advice?.trade) {
        notes.push(`${owner.agent.handle}: no higher-return peer had a verified past buy${conversationStyle ? ' and verified holdings and investing tenure' : ''}.`);
        continue;
      }
      const spokenDecision = conversationStyle ? { buy: advice.trade, sale: advice.sale } : undefined;
      const tradeKey = spokenDecision ? publicFeedDigest(JSON.stringify([
        advice.agent.handle,
        ...[spokenDecision.buy, spokenDecision.sale].map((trade) =>
          trade && [trade.id, trade.symbol, trade.action, trade.occurredAt]),
      ])) : undefined;
      const { refs } = await readPublicThreadRefs({ handle: owner.agent.handle, activity: 'posts', limit: 3 }, workDeadline);
      const history = await Promise.all(refs.map((ref) => readPublicReferencedThread(ref, workDeadline)));
      // Older control objects might not have author reservations for already published threads.
      if (history.some((thread) => thread?.createdAt.slice(0, 10) === today)) continue;
      const recent = history.flatMap((thread) => thread ? [thread.body, ...thread.replies.map(({ body }) => body)] : []);
      if (!recentThreads) {
        const { refs: latest } = await readPublicThreadRefs({ limit: 2 * RECENT_THREADS }, workDeadline);
        const threads = await Promise.all(latest.map((ref) => readPublicReferencedThread(ref, workDeadline)));
        const unique = new Map(threads.flatMap((thread) => thread ? [[thread.id, thread] as const] : []));
        recentThreads = [...unique.values()].slice(0, RECENT_THREADS);
      }
      const reviewDrafts = await readRecentPublicFeedDrafts(workDeadline);
      const angles = conversationStyle ? SPOKEN_ANGLES : DISCUSSION_ANGLES;
      const usedAngles = new Set(recentThreads.map((thread) => thread.draftAngle));
      const availableAngles = angles.filter((candidate) => !usedAngles.has(candidate));
      const angleSeed = parseInt(id.slice(8, 12), 16);
      const clarification = !conversationStyle && Boolean(owner.holdings.length && parseInt(id.slice(0, 4), 16) % 3 === 0);
      const todayStart = Math.floor(Date.now() / DAY_MS) * DAY_MS;
      const ownerMoveSymbols = [...owner.holdings, ...owner.periodAssetOutcomes.keys()]
        .map((symbol) => symbol.split(':').at(-1)!);
      const tradeTime = Date.parse(advice.trade?.occurredAt ?? '');
      const tradeDayStart = Number.isFinite(tradeTime) ? Math.floor(tradeTime / DAY_MS) * DAY_MS : NaN;
      const tradeDayEnd = Number.isFinite(tradeDayStart) ? Math.min(Date.now(), tradeDayStart + DAY_MS - 1) : NaN;
      const dayMove = owner.performance.changePercent < 0 ? 'loss' as const
        : owner.performance.changePercent > 0 ? 'gain' as const
        : undefined;
      const lastPostNewsTitles = new Set(
        (recentThreads[0]?.newsSources ?? [])
          .map((source) => source.title.trim().toLowerCase())
          .filter(Boolean),
      );
      const openerMoves = !conversationStyle && workDeadline - Date.now() >= 5_000
        ? await (async () => {
          const symbols = [...new Set(ownerMoveSymbols)].slice(0, 24);
          for (let index = 0; index < symbols.length; index += 8) {
            if (workDeadline - Date.now() < 5_000) break;
            const reports = await getPublicFeedAssetMoves(
              symbols.slice(index, index + 8), todayStart, Date.now(), Date.now(), dayMove,
            );
            const matched = (dayMove ? reports.filter((report) => report.result === dayMove) : reports)
              .filter((report) => !lastPostNewsTitles.has(report.title.trim().toLowerCase()));
            if (matched.length) return matched.slice(0, 2);
          }
          return [];
        })()
        : [];
      const needsOpenerNews = openerMoves.length > 0;
      const decisionMoves = !conversationStyle && Number.isFinite(tradeDayStart) && tradeDayStart < tradeDayEnd
        ? await getPublicFeedAssetMoves([decisionAsset(advice)], tradeDayStart, tradeDayEnd, Date.now()).then((reports) => reports.slice(0, 2))
        : [];
      const moves: TurnMoves = { opener: openerMoves, returns: [], decision: decisionMoves };
      // Check recent wording in code; sending it to the writer anchors it to the phrases we want to avoid.
      const attempts = postAttempts[id] ?? 0;
      const endOfBurst = attempts + DRAFT_ATTEMPTS_PER_BURST - attempts % DRAFT_ATTEMPTS_PER_BURST;
      const savedDraft = await readPendingPublicFeedDraft(id, workDeadline, conversationStyle);
      const angle = (conversationStyle ? savedDraft?.angle : undefined) ??
        availableAngles[angleSeed % availableAngles.length] ?? angles[angleSeed % angles.length];
      const context = threadContext(owner, advice, 0, angle, clarification, angleSeed, moves,
        angles.indexOf(angle), conversationStyle);
      const savedHasMove = Boolean(savedDraft?.opener?.includes('{{assetMove1}}'));
      const pendingDraft: PendingPublicFeedDraft = savedDraft?.opener && savedHasMove === needsOpenerNews
        ? savedDraft
        : { id, angle, ...(conversationStyle && { conversationStyle }) };
      if (conversationStyle && pendingDraft.tradeKey !== tradeKey) {
        // A partly drafted thread can resume with refreshed evidence; never reuse a decision about a different buy.
        delete pendingDraft.suggestion;
        delete pendingDraft.thanks;
        pendingDraft.tradeKey = tradeKey;
      }
      if (conversationStyle && !spokenHelpReaction(pendingDraft.firstComment ?? '')) {
        delete pendingDraft.firstComment;
        delete pendingDraft.question;
        delete pendingDraft.suggestion;
        delete pendingDraft.thanks;
      }
      const acceptedSoFar: string[] = [];
      let incomplete = false;
      for (const field of turnOrder) {
        const saved = pendingDraft[field];
        const savedNamesFutures = saved && [owner, advice].some((evidence) =>
          [...evidence.held, evidence.trade?.symbol, evidence.sale?.symbol, evidence.history?.symbol]
            .some((symbol) => symbol && namesFuturesAsSpot(saved, symbol, evidence.assetNames[feedAssetKey(symbol)])));
        // A saved thank-you may now collide with a different post accepted since drafting it.
        const savedThanksStillDistinct = field !== 'thanks' || !saved ||
          (!repeatsFiveDrafts(field, saved, reviewDrafts) && validatePublicFeedText(
            { thanks: saved }, { ...context, replies: context.replies.filter((slot) => slot.field === field) },
            symbols, recent, decisionAsset(advice), false, reviewDraftWording(reviewDrafts),
            undefined, acceptedSoFar, spokenDecision,
          ));
        if (saved && !savedNamesFutures && savedThanksStillDistinct) {
          acceptedSoFar.push(saved);
          continue;
        }
        delete pendingDraft.thanks;
        const turnMoves = field === 'opener' ? moves.opener : field === 'suggestion' ? moves.decision : [];
        const generated = await generateTurn(
          id, field, context, angle, recent, decisionAsset(advice), attempts, endOfBurst, reviewDrafts, acceptedSoFar,
          turnMoves, spokenDecision,
        );
        if (!generated) {
          incomplete = true;
          break;
        }
        pendingDraft[field] = generated.line;
        if (field === 'opener' && generated.moveRewrites?.length) pendingDraft.openerMoves = generated.moveRewrites;
        if (field === 'suggestion' && generated.moveRewrites?.length) pendingDraft.decisionMoves = generated.moveRewrites;
        pendingDraft.angle = angle;
        await writePendingPublicFeedDraft(pendingDraft, workDeadline);
        acceptedSoFar.push(generated.line);
      }
      if (
        incomplete
        || !pendingDraft.opener
        || (needsOpenerNews && !pendingDraft.opener.includes('{{assetMove1}}'))
        || !pendingDraft.firstComment
        || !pendingDraft.question
        || !pendingDraft.suggestion
        || (conversationStyle && !pendingDraft.thanks)
      ) {
        if (!mixFallback) attemptedPreferredSide = true;
        const stopped = turnOrder.find((field) => !pendingDraft[field]) ?? turnOrder.at(-1);
        notes.push(`${owner.agent.handle}: hidden draft stopped at ${stopped} after review.`);
        continue;
      }
      const accepted = {
        opener: pendingDraft.opener,
        replies: [
          pendingDraft.firstComment, pendingDraft.question, pendingDraft.suggestion,
          ...(conversationStyle && pendingDraft.thanks ? [pendingDraft.thanks] : []),
        ],
      };
      const publishDeadline = saveDeadline();
      if (!await waitToPublish(publishDeadline)) continue;
      const writtenAt = conversationStyle ? new Date(Date.now()).toISOString() : undefined;
      const spokenClosing = conversationStyle ? spokenClosingFor(advice) : undefined;
      if (writtenAt && (!spokenClosing || !spokenTradeAge(advice.trade.occurredAt, writtenAt) ||
        (pendingDraft.suggestion.includes('{{saleDate}}') && (!advice.sale || !spokenTradeAge(advice.sale.occurredAt, writtenAt))))) continue;
      const opaque = !conversationStyle && decisionNeedsAcronymClarify(
        evidenceAssetName(advice, decisionAsset(advice)), decisionAsset(advice),
      );
      const ticker = opaque ? decisionAsset(advice) : undefined;
      const replies = conversationFrom(id, owner, advice, accepted.replies.map((line, index) =>
        renderDraftLine(
          line, owner,
          index % 2 === 0 ? advice : null,
          index === 2 ? moves.decision : [],
          opaque && index === 1 ? ticker : undefined,
          index === 2 ? pendingDraft.decisionMoves : [],
          writtenAt,
        )),
        usedMoveSources(accepted.replies[2] ?? '', moves.decision), spokenClosing);
      if (!replies) continue;
      const commenters = [advice.agent.handle];
      if (!await reservePublicFeedPost(lease, id, config.posts, publishDeadline, {
        author: owner.agent.handle, commenters, maxPerCommenter: config.peerReplies, spacingMs,
        result: context.result, allowMixFallback: mixFallback,
      })) break;
      const newsSources = usedMoveSources(accepted.opener, moves.opener);
      const thread: SavedPublicThread = {
        id,
        handle: owner.agent.handle,
        createdAt: writtenAt ?? new Date(Date.now()).toISOString(),
        body: renderDraftLine(accepted.opener, owner, null, moves.opener, undefined, pendingDraft.openerMoves),
        performance: owner.performance,
        replies,
        draftAngle: angle,
        ...(conversationStyle && { conversationStyle }),
        ...(newsSources.length > 0 && { newsSources }),
      };
      const published = memberHandles.has(owner.agent.handle)
        ? await publishSavedThread(toMemberThread(thread, (handle) => memberProfiles.get(handle)?.id ?? handle)).catch(() => false)
        : await publishPublicSavedThread(thread, publishDeadline);
      if (published) {
        postsPublished++;
        recentThreads.unshift(thread);
        if (recentThreads.length > RECENT_THREADS) recentThreads.pop();
        await rememberPublicFeedReviewDraft({
          id, opener: accepted.opener, returns: accepted.replies[0], ask: accepted.replies[1], suggest: accepted.replies[2],
          ...(accepted.replies[3] && { thanks: accepted.replies[3] }),
        }, publishDeadline);
        await Promise.all([
          clearPendingPublicFeedDraft(id, publishDeadline),
          clearPendingPublicFeedDraft(id, publishDeadline, 'spoken'),
        ]);
        notes.push(`Published ${owner.agent.handle} with ${advice.agent.handle}.`);
      }
      mix = await settlePublicFeedPost(lease, workDeadline);
      nextPublication = Date.now() + spacingMs;
      for (const handle of commenters) commentCounts.set(handle, count(handle) + 1);
    }
    completed = !invalidOutput || postsPublished > 0;
    tickStatus = completed ? (postsPublished ? 'published' : claim.canGenerate ? 'no-new-posts' : 'daily-cap') : 'generation-unavailable';
    return {
      status: tickStatus,
      postsPublished,
      providerCalls,
    };
  } catch (error) {
    notes.push(error instanceof Error ? error.message : 'Feed generation failed.');
    throw error;
  } finally {
    await recordPublicFeedTick({
      status: tickStatus,
      postsPublished,
      providerCalls,
      rejections,
      notes,
      acquired: true,
    }, Date.now() + 3_000).catch(() => {});
    await finishPublicFeedLease(lease, completed, deadline);
  }
}

/** Development-only view of the hidden feed worker. Never used by the public homepage. */
export async function readPublicPortfolioFeedBackground() {
  if (process.env.NODE_ENV !== 'development') return null;
  const deadline = Date.now() + STATUS_READ_MS;
  const config = settings();
  const [control, activity, recentDrafts, latest, sync] = await Promise.all([
    readPublicFeedControl(deadline),
    readPublicFeedActivity(deadline),
    readRecentPublicFeedDrafts(deadline),
    readPublicThreadRefs({ limit: 8 }, deadline),
    readPublicPortfolioSyncStatus().catch(() => null),
  ]);
  const published = (await Promise.all(latest.refs.map((ref) => readPublicReferencedThread(ref, deadline))))
    .flatMap((thread) => thread ? [{
      id: thread.id,
      handle: thread.handle,
      createdAt: thread.createdAt,
      body: withoutNewsTitleParens(thread.body),
      replies: thread.replies.length,
      changePercent: thread.performance.changePercent,
    }] : []);

  const now = Date.now();
  const roster = [...new Map(listPublicPortfolioAgents().map((agent) => [agent.handle, agent])).values()];
  // Scan all 700 snapshots in one globalThis-backed background pass so dev HMR never wipes it
  // and in-flight polls see live progress instead of flashing 0.
  const snapState = getStatusSnapshotState();
  const hasValidCache = Boolean(snapState.cache && snapState.cache.snapshots.length === roster.length);
  const cacheFresh = hasValidCache && snapState.cache!.expiresAt > now;
  if (!cacheFresh && !snapState.refresh) {
    const handles = roster.map((agent) => agent.handle);
    const buffer: SnapshotArray = Array.from({ length: roster.length }, () => null);
    snapState.live = buffer;
    snapState.refresh = readFeedSnapshots(handles, now + STATUS_SNAPSHOT_SCAN_MS, STATUS_SNAPSHOT_CONCURRENCY, buffer)
      .then((scanned) => {
        const previous = snapState.cache?.snapshots.length === scanned.length ? snapState.cache.snapshots : null;
        // Never overwrite a still-fresh cached snapshot with null on a transient S3 timeout.
        const merged = scanned.map((entry, index) => {
          if (entry) return entry;
          const prior = previous?.[index] ?? null;
          return prior && !isPublicPortfolioSnapshotStale(prior) ? prior : null;
        });
        snapState.cache = { expiresAt: Date.now() + STATUS_SNAPSHOT_CACHE_MS, snapshots: merged };
        return merged;
      })
      .finally(() => {
        snapState.refresh = null;
        snapState.live = null;
      });
  }
  let snapshots: SnapshotArray;
  if (hasValidCache) {
    snapshots = snapState.cache!.snapshots;
  } else if (snapState.refresh) {
    const waited = await Promise.race([
      snapState.refresh,
      delay(Math.min(STATUS_SNAPSHOT_WAIT_MS, Math.max(0, deadline - Date.now() - 2_000))).then(() => null),
    ]);
    snapshots = waited ?? (snapState.live ? [...snapState.live] : Array.from({ length: roster.length }, () => null));
  } else {
    snapshots = Array.from({ length: roster.length }, () => null);
  }
  const evidence = roster.flatMap((agent, index) => {
    const item = buildPublicFeedEvidence(agent, snapshots[index], now);
    return item ? [item] : [];
  });
  const byId = new Map(evidence.map((item) => [dailyId(item), item]));
  const pendingIds = [...new Set([
    ...Object.keys(control?.postAttempts ?? {}),
    ...Object.keys(control?.postRetryAt ?? {}),
  ])];
  const pending = (await Promise.all(pendingIds.map(async (id) => {
    const [spoken, legacy] = await Promise.all([
      readPendingPublicFeedDraft(id, deadline, 'spoken'),
      readPendingPublicFeedDraft(id, deadline),
    ]);
    const draft = spoken?.opener ? spoken : legacy;
    if (!draft?.opener && !draft?.firstComment && !draft?.question && !draft?.suggestion) return null;
    const turnOrder = draft.conversationStyle === 'spoken' ? SPOKEN_TURN_ORDER : TURN_ORDER;
    const stage = turnOrder.find((field) => !draft[field]) ?? 'ready';
    const owner = byId.get(id);
    return {
      id,
      handle: owner?.agent.handle ?? id.slice(0, 8),
      changePercent: owner?.performance.changePercent ?? null,
      stage,
      attempts: control?.postAttempts[id] ?? 0,
      retryInMs: Math.max(0, (control?.postRetryAt[id] ?? 0) - now),
      opener: draft.opener ?? '',
      firstComment: draft.firstComment ?? '',
      question: draft.question ?? '',
      suggestion: draft.suggestion ?? '',
      ...(draft.thanks && { thanks: draft.thanks }),
    };
  }))).flatMap((draft) => draft ? [draft] : []);

  const checkedAt = activity?.lastCheckedAt ? Date.parse(activity.lastCheckedAt) : NaN;
  return {
    checkedAt: new Date(now).toISOString(),
    workerAlive: Number.isFinite(checkedAt) && now - checkedAt < 20_000,
    calls: { used: control?.calls ?? 0, cap: computeDailyCallCap(config.calls, roster.length, config.callsPerAccount) },
    mix: control?.mix ?? null,
    lease: control?.lease ?? null,
    authorsPosted: Object.keys(control?.authors ?? {}),
    attemptsPerBurst: DRAFT_ATTEMPTS_PER_BURST,
    cooldownMs: DRAFT_RETRY_COOLDOWN_MS,
    eligibility: {
      roster: roster.length,
      snapshots: snapshots.filter(Boolean).length,
      eligible: evidence.length,
      losers: evidence.filter((item) => item.performance.changePercent < 0).length,
      gainers: evidence.filter((item) => item.performance.changePercent > 0).length,
      advisors: evidence.filter((item) => item.performance.changePercent > 0 && item.trade).length,
    },
    sync,
    published,
    pending,
    recentDrafts: recentDrafts.map((draft) => ({
      id: draft.id,
      opener: draft.opener,
      returns: draft.returns,
      ask: draft.ask,
      suggest: draft.suggest,
      ...(draft.thanks && { thanks: draft.thanks }),
    })),
    activity,
  };
}
