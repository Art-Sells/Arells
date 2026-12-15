import { setTimeout as delay } from 'node:timers/promises';
import type { FeedAuthor, FeedNews, FeedPage, FeedPost, FeedReply, FeedReplyTrade } from '../agentFeed';
import { FEED_RETURN_TOKEN, feedReturnPhrase, normalizeSavedFeedReturn } from '../feedReturn';
import { assetDisplayName, assetTicker, decisionNeedsAcronymClarify, preferAssetNamesInProse } from '../assetDisplayName';
import { DISCUSSION_SAMPLE_TOLERANCE_MS, type PublicPortfolioAgent } from '../publicPortfolio';
import { publicTradeSuggestion } from '../publicTradeSuggestion';
import { agentEnvironment } from './agentEnvironment';
import { FeedTextProviderError, type AgentFeedTextProvider, type FeedTextContext } from './agentFeedText';
import { getPublicPortfolioAgentByHandle, listPublicPortfolioAgents, readPublicPortfolioSnapshot } from './publicPortfolios';
import {
  addPublicFeedSymbols, buildPublicFeedEvidence, copyPublicPerformance, copyPublicReplyTrade,
  evidenceAssetName, isBarePublicPortfolioRecap, validatePublicFeedText, type DraftWording, type PublicFeedEvidence,
} from './publicPortfolioFeedEvidence';
import { copyPublicFeedNews, getPublicFeedAssetMoves, type ReportedAssetMove } from './publicPortfolioFeedNews';
import {
  acquirePublicFeedLease, finishPublicFeedLease, publicFeedDigest, publishPublicSavedThread,
  readPublicReferencedThread, readPublicSavedThread, readPublicThreadRefs,
  reservePublicFeedCall, reservePublicFeedPost, settlePublicFeedPost, withinPublicFeedDeadline, PublicFeedTimeout, DRAFT_ATTEMPTS_PER_BURST,
  type PublicFeedActivity, type SavedPublicReply, type SavedPublicThread,
} from './publicPortfolioFeedStore';

const PAGE_SIZE = 10;
const WORK_MS = 23_000;
const FINISH_MS = 2_000;
const READ_MS = 9_000;
const RECENT_THREADS = 10;
const DAY_MS = 86_400_000;
/** Local watch burns attempts on rejected drafts; keep the 5s loop from stalling on the daily cap. */
const LOCAL_DAILY_GROK_CALLS = 500;

function setting(name: string, fallback: number, min: number, max: number) {
  const raw = agentEnvironment(`PUBLIC_PORTFOLIO_FEED_${name}`);
  return raw && /^\d+$/.test(raw) ? Math.min(max, Math.max(min, Number(raw))) : fallback;
}

function settings() {
  return {
    // EventBridge’s floor is 1 minute; within each tick, posts can land every few seconds.
    cadence: setting('CADENCE_MINUTES', 1, 1, 1440),
    calls: process.env.NODE_ENV === 'development' ? LOCAL_DAILY_GROK_CALLS : setting('MAX_DAILY_CALLS', 40, 0, 100),
    posts: setting('POSTS_PER_RUN', 4, 1, 4),
    spacingMs: setting('POST_SPACING_SECONDS', 5, 0, 30) * 1000,
    // Local: sample the full roster so trade-capable gainer advisors are not left out of a small draw.
    snapshots: process.env.NODE_ENV === 'development' ? 63 : setting('SNAPSHOTS_PER_RUN', 20, 2, 32),
    // One gainer with a verified trade may advise many losers the same day — do not starve the feed at 2.
    peerReplies: setting('MAX_DAILY_PEER_REPLIES', 100, 1, 500),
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
  // Opaque-asset exception: decision → “What is X?” → plain-English answer (5 replies).
  if (replies.length === 5) {
    return fourth.handle === handle && fourth.body.endsWith('?') &&
      fifth.handle === returns.handle && !fifth.body.includes('?');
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

function project(thread: SavedPublicThread, handle?: string, activity?: PublicFeedActivity): FeedPost | null {
  const seenReplies = new Set<string>();
  const uniqueReplies = thread.replies.filter(({ id }) => {
    if (seenReplies.has(id)) return false;
    seenReplies.add(id);
    return true;
  });
  const isAdvice = isAdviceThread(thread.handle, uniqueReplies);
  // Advice is 3 replies, or 5 when an opaque ticker gets a follow-up “What is …?” pair.
  // A legacy 4th author-close reply stays hidden.
  const visibleReplies = isAdvice
    ? uniqueReplies.slice(0, uniqueReplies.length >= 5 ? 5 : 3)
    : uniqueReplies;
  // Every question must be answered, so a thread that still ends on a question is never shown.
  const last = visibleReplies.at(-1)?.body ?? thread.body;
  if (last.includes('?')) return null;
  const owner = getPublicPortfolioAgentByHandle(thread.handle);
  if (!owner || (handle && activity === 'posts' && owner.handle !== handle) ||
    (handle && activity === 'replies' && owner.handle === handle)) return null;
  // Generated drafts already use formatted facts. Legacy cleanup must not
  // rewrite a percentage quoted verbatim from a news headline.
  const legacy = !thread.draftAngle;
  const opener = legacy
    ? thread.body.replace(/(?<=[.!])\s+[\p{L}\d_.:/+-]+ (?:drove the biggest (?:jump|drop)|was the main position in focus)\.$/iu, '')
    : thread.body;
  const post: FeedPost = {
    id: thread.id, author: author(owner), createdAt: thread.createdAt,
    body: legacy ? normalizeSavedFeedReturn(opener, thread.performance.changePercent) : opener,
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
  while (posts.length < PAGE_SIZE && consumed < refs.length) {
    const batch = await Promise.all(refs.slice(consumed, consumed + 6).map(async (ref) => {
      const thread = await readPublicReferencedThread(ref, deadline);
      if (!thread) return null;
      // Keep portfolio-only updates on profiles, but do not show them as Home discussions.
      if (!handle && !thread.replies.length && isBarePublicPortfolioRecap(thread.body)) return null;
      return project(thread, handle, options.activity);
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
    const anchored = project(linked, handle);
    if (anchored) posts.push(anchored);
  }
  posts.sort((a, b) => b.createdAt.localeCompare(a.createdAt) || a.id.localeCompare(b.id));
  return { posts, nextCursor: hasMore || consumed < refs.length ? refs[consumed - 1]?.cursor ?? null : null };
}

/** Decision asset ticker for prompts/validation: cleaned history symbol, else the verified trade’s coin. */
function decisionAsset(peer: PublicFeedEvidence): string {
  if (peer.history?.symbol) return peer.history.symbol;
  const symbol = peer.trade?.symbol ?? '';
  return symbol.replace(/(?:\s+\((?:spot|perp)\)|-PERP)$/i, '').split('/')[0].trim();
}

/** Only a gainer up more than the author, with a verified past trade (realized $ optional), may run the decision thread. */
function findTradingPeer(owner: PublicFeedEvidence, candidates: PublicFeedEvidence[], excluded: ReadonlySet<string>) {
  return candidates.find((candidate) =>
    candidate.agent.handle !== owner.agent.handle &&
    !excluded.has(candidate.agent.handle) &&
    candidate.performance.changePercent > 0 &&
    candidate.performance.changePercent > owner.performance.changePercent &&
    candidate.trade,
  );
}

function threadId(handle: string, period: string) {
  return publicFeedDigest(`public:${handle}:${period}`).slice(0, 32);
}

function dailyId({ agent, cohort, periodEnd }: PublicFeedEvidence) {
  const day = cohort.includes(':') ? new Date(periodEnd - 1).toISOString().slice(0, 10) : cohort;
  return threadId(agent.handle, day);
}

const FIELD_NAMES = ['firstComment', 'question', 'suggestion', 'secondComment', 'clarify'] as const;
type SlotSpeaker = FeedTextContext['replies'][number]['speaker'];
type AcceptedDraft = NonNullable<ReturnType<typeof validatePublicFeedText>>;

const DISCUSSION_ANGLES = [
  'how much exposure feels comfortable', 'what counts as enough evidence before changing course',
  'which holding deserves more time', 'how to separate one result from a longer record',
  'whether a result changes the original reason for owning an asset', 'how to put one concentrated position in perspective',
  'what to review at the next portfolio check', 'how to distinguish realized results from open positions',
  'how a long-term view changes the reaction to one rough result', 'how to avoid overreacting to a strong result',
  'what would make a holding worth reconsidering', 'what lesson from the trade record is most relevant now',
];
const OPENER_STYLES = [
  'Lead with how this result feels right now.',
  'Start with the detail that stood out, and say why it matters to me.',
  'Contrast my immediate reaction with how I look at the result now.',
  'Start with a short, conversational observation about my own portfolio.',
];
const QUESTION_STYLES = [
  'Ask what they did that helped their result.',
  'Ask how they handled the part that matters most.',
  'Ask what move they made when things got unclear.',
  'Ask how they got through a similar stretch.',
];
const DECISION_STYLES = [
  'Lead with the concrete move I already made.',
  'Start with what I did first, then why it fit me.',
  'Name the action from my record before anything else.',
  'Describe the trade I took in plain past tense.',
  'Open with what I bought, sold, opened, or closed.',
  'Say what I did when the same kind of pressure showed up.',
  'Lead with my actual decision, not a tip for anyone else.',
  'Start from the fill on my record and stay in past tense.',
  'Mention the move I already took, then one short reason it was mine.',
  'Describe what I did with the named asset, not what someone else should do.',
  'Open with my past action on the asset before any reflection.',
  'Keep the focus on the decision I already made.',
];
type TurnMoves = { opener: ReportedAssetMove[]; returns: ReportedAssetMove[] };

/**
 * One conversation per post. Only a gainer up more than the author may comment — never a loss, never a
 * two-gainer congratulations thread. Flow: gainer reacts → author asks what they did → gainer reports a
 * verified past decision. Opaque decision labels (XE, GATX, …) add two more turns: author asks what it
 * is, then the peer answers in plain English.
 */
function threadContext(
  owner: PublicFeedEvidence, advice: PublicFeedEvidence | null, congrats: number,
  angle: string, clarification: boolean, styleSeed: number, moves: TurnMoves, suggestionStyleSeed = styleSeed,
): FeedTextContext {
  const change = owner.performance.changePercent;
  const result = change > 0 ? 'gain' : change < 0 ? 'loss' : 'flat';
  const completedEarlier = new Date(owner.periodEnd).toISOString().slice(0, 10) !== new Date(Date.now()).toISOString().slice(0, 10);
  const style = OPENER_STYLES[styleSeed % OPENER_STYLES.length];
  const questionStyle = QUESTION_STYLES[(styleSeed >> 2) % QUESTION_STYLES.length];
  const parts: string[] = [
    `opener: ${result === 'loss' ? 'Share a setback, doubt, or frustration' :
      result === 'gain' ? 'Share a good moment, relief, or a reason to stay cautious' :
      'Share an observation about the flat result'}. ${style} ` +
    `${FEED_RETURN_TOKEN} is optional. No question or advice. ` +
    (completedEarlier ? 'This sample ended before today UTC. Current feelings are fine, but don’t describe the measured return as today’s move. ' : '') +
    (clarification ? 'Do not name a holding in this opener; the commenter will ask. ' : '') +
    `Topic to explore: ${angle}.`,
  ];
  const replies: FeedTextContext['replies'] = [];
  const asset = advice ? decisionAsset(advice) : '';
  const assetLabel = advice && asset ? evidenceAssetName(advice, asset) : '';
  const assetCode = asset ? assetTicker(asset) : '';
  const opaqueAsset = Boolean(asset && assetLabel && decisionNeedsAcronymClarify(assetLabel, asset));
  const hasHistory = Boolean(advice?.history);
  const add = (speaker: SlotSpeaker, field: FeedTextContext['replies'][number]['field'], instruction: string) => {
    parts.push(`${field}: ${instruction}`);
    replies.push({ speaker, field });
  };
  if (advice && asset) {
    add(
      'returns', FIELD_NAMES[0],
      `Write ${clarification ? 'one short sentence' : 'one or two short sentences'} reacting to the specific feeling or concern in the opener. ` +
      `${result === 'loss' ? 'Show some sympathy without implying my own result was a loss.' :
        result === 'gain' ? 'Sound genuinely pleased for the author.' : 'Engage with a detail the author shared.'} ` +
      (clarification ? '' :
        'If the opener used an unexplained acronym or opaque short name, end with one short question asking what it is (e.g. “What is KYTOS?”). ') +
      'No advice or statement of my own return; the app adds it.',
    );
    add(
      'ask', FIELD_NAMES[1],
      (clarification ? 'The app answers the holdings question. Write only the next question. ' : '') +
      `Write one direct past-tense question about what the other speaker already did. ${questionStyle} ` +
      'Start with “What did you” or “How did you”. No recommend, suggest, or consider. ' +
      (clarification || opaqueAsset ? '' :
        'If the prior reply asked what an acronym is, answer that first in plain spoken English, then ask your decision question. '),
    );
    add(
      'suggest', FIELD_NAMES[2],
      `${DECISION_STYLES[suggestionStyleSeed % DECISION_STYLES.length]} ` +
      `Describe the past decision I already made involving ${assetLabel}. Use I or my. ` +
      'Stay in past tense. Do not suggest, recommend, or consider anything for the other speaker. ' +
      `Write one or two short sentences. Name the asset as “${assetLabel}”` +
      (assetLabel.toUpperCase() === asset.toUpperCase() ? '' : `; do not write the ticker ${asset}`) +
      '. Do not invent any other company or ticker. ' +
      (hasHistory
        ? 'No market or asset performance claims. The app adds my realized result.'
        : 'No market or asset performance claims. Do not invent dollar amounts or trade counts.') +
      (opaqueAsset ? ' Do not define or expand the acronym here; a later turn asks what it is.' :
        ' If a prior turn asked what an acronym means, answer that briefly in plain English before describing the decision.'),
    );
    if (opaqueAsset) {
      const askAbout = assetCode || assetLabel;
      const knownName = assetLabel.toUpperCase() !== askAbout.toUpperCase();
      add(
        'acronymAsk', FIELD_NAMES[3],
        `Ask only what “${askAbout}” is in one short question (e.g. “What is ${askAbout}?”). ` +
        'No other question. No recommend, suggest, or consider.',
      );
      add(
        'acronymAnswer', FIELD_NAMES[4],
        knownName
          ? `Answer in one short sentence that starts by naming the ticker, then uses the token {{assetName}} for the verified name ` +
            `(e.g. “${askAbout} is {{assetName}}.”). You may add one brief everyday clause after that. ` +
            'Do not invent a different company, product, sector, or fund type. Do not restate the trading decision. No question.'
          : `We have no verified expansion for “${askAbout}”. Write exactly: “${askAbout} is a position I already keep in my book.” ` +
            'Do not invent what kind of company, ETF, coin, or product it is. No question.',
      );
    }
  } else {
    for (let index = 0; index < congrats; index++) {
      add(
        'congrats', FIELD_NAMES[index],
        `${result === 'gain' ? 'Share in the good result' : 'Acknowledge my concern with encouragement or sympathy'}. ` +
        'Refer to something specific I said; don’t recycle generic praise. ' +
        'Do not recommend, suggest, or consider buying, holding, selling, or any asset. No question.',
      );
    }
  }
  for (const role of ['opener', 'returns'] as const) {
    if (!moves[role].length) continue;
    const tokens = moves[role].map(({ symbol }, index) => `{{assetMove${index + 1}}} for ${assetDisplayName(symbol)}`);
    parts.push(`${role === 'opener' ? 'opener' : 'firstComment'}: If relevant, include ${tokens.join(' or ')} as a standalone sentence. ` +
      'Put any personal reaction in its own sentence. Do not copy the story or imply this caused a portfolio result.');
  }
  return {
    result,
    focus: parts.join('\n'),
    replies,
    publicFacts: {
      ownerSymbols: owner.holdings,
      ownerProfitableAssets: owner.profitableAssets,
      peerSymbols: advice ? [...new Set([...advice.holdings, ...advice.profitableAssets, asset].filter(Boolean))] : [],
      clarification,
      peerHasHistory: hasHistory,
      assetNames: {
        ...owner.assetNames,
        ...(advice?.assetNames ?? {}),
        ...(asset && assetLabel && assetLabel !== asset ? { [asset]: assetLabel } : {}),
      },
      moves: {
        opener: moves.opener.map(({ symbol, result, title, publisher }) => ({ symbol, result, title, publisher })),
        returns: moves.returns.map(({ symbol, result, title, publisher }) => ({ symbol, result, title, publisher })),
      },
    },
  };
}

const RETURN_CLAUSES = ['I finished', 'My portfolio finished', 'I ended', 'My own result was'];
const HOLDINGS_QUESTIONS = ['What were you holding?', 'Which assets did you hold?', 'What positions were you holding?'];
const endSentence = (label: string) => /[.!?]$/.test(label) ? label : `${label}.`;

/** Add standard, verified facts before validation. Never supply the creative reply itself. */
function addDraftFacts(output: unknown, context: FeedTextContext, seed: number): unknown {
  if (!output || typeof output !== 'object' || Array.isArray(output) || !context.publicFacts) return output;
  const fields = { ...output } as Record<string, unknown>;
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
    } else if (speaker === 'suggest' && context.publicFacts.peerHasHistory &&
      !text.includes('{{basis}}') && !text.includes('{{history}}')) {
      const evidence = seed % 2 === 0 ? 'My record shows {{history}}.' : 'For me, that was {{basis}}.';
      fields[field] = `${endSentence(text)} ${evidence}`;
    }
  }
  return fields;
}

function renderDraftLine(
  body: string, owner: PublicFeedEvidence, peer: PublicFeedEvidence | null,
  moves: ReportedAssetMove[] = [],
) {
  const history = peer?.history;
  const amount = history ? Math.abs(history.realizedPnlUsd).toLocaleString('en-US', { maximumFractionDigits: 2 }) : '';
  const names = { ...owner.assetNames, ...(peer?.assetNames ?? {}) };
  const rendered = body.replace(FEED_RETURN_TOKEN, () => feedReturnPhrase((peer ?? owner).performance.changePercent))
    .replace('{{holdings}}', () => owner.holdings.slice(0, 2).map((symbol) => evidenceAssetName(owner, symbol)).join(' and '))
    .replace('{{basis}}', () => history ? (history.realizedPnlUsd > 0 ? 'my strongest realized gain' : 'my smallest realized loss') : '')
    .replace('{{history}}', () => history ?
      `about $${amount} in realized ${history.realizedPnlUsd > 0 ? 'profit' : 'loss'} across ${history.tradeCount} ${history.tradeCount === 1 ? 'trade' : 'trades'}` : '')
    .replace('{{assetName}}', () => {
      const symbol = peer ? decisionAsset(peer) : '';
      return symbol ? evidenceAssetName(peer!, symbol) : '';
    })
    .replace(/\{\{assetMove([12])\}\}/g, (_token, index: string) => {
      const move = moves[Number(index) - 1];
      return move ? `${move.publisher} reported that ${assetDisplayName(move.symbol, names[move.symbol])} ${move.result === 'gain' ? 'rose' : 'fell'} (“${move.title}”)` : '';
    });
  // Model drafts often still emit tickers; rewrite before S3 so Home matches badges.
  return preferAssetNamesInProse(rendered, names);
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

/** Advice thread replies: three by default, five when an opaque asset needs a follow-up acronym Q&A. */
function conversationFrom(
  id: string, owner: PublicFeedEvidence, advice: PublicFeedEvidence, lines: readonly string[], newsSources: FeedNews[],
) {
  const suggestion = commentFrom(id, 2, advice, lines[2]);
  if (!suggestion || !lines[0] || !lines[1]) return null;
  const core = [
    { ...plainReplyFrom(id, 0, advice, lines[0]), ...(newsSources.length > 0 && { newsSources }) },
    authorReplyFrom(id, owner.agent.handle, 1, lines[1]),
    suggestion,
  ];
  if (lines.length < 5) return core;
  if (!lines[3] || !lines[4]) return null;
  return [
    ...core,
    authorReplyFrom(id, owner.agent.handle, 3, lines[3]),
    plainReplyFrom(id, 4, advice, lines[4]),
  ];
}

export async function generatePublicPortfolioFeed(
  provider: AgentFeedTextProvider,
  options: {
    intervalMs?: number; maxWorkMs?: number; singleUpdate?: boolean; postSpacingMs?: number;
    retryRevision?: string; onDraftRejected?: (reason: string) => void;
  } = {},
) {
  const config = settings();
  const deadline = Date.now() + (options.maxWorkMs ?? WORK_MS);
  const workDeadline = deadline - FINISH_MS;
  const claim = await acquirePublicFeedLease(config.cadence, config.calls, workDeadline, {
    intervalMs: options.intervalMs, allowReplyOnly: true, retryRevision: options.retryRevision,
  });
  if (claim.outcome !== 'acquired') return { status: claim.outcome, postsPublished: 0, providerCalls: 0 };
  const { lease, commentCounts, claimedCommenters, authors, postAttempts, postRetryAt } = claim;
  const updateCap = options.singleUpdate ? 1 : config.posts;
  const spacingMs = options.postSpacingMs ?? config.spacingMs;
  let nextPublication = claim.lastPostAt + spacingMs;
  let completed = false;
  let providerCalls = 0;
  let postsPublished = 0;
  let invalidOutput = false;
  try {
    const roster = [...new Map(listPublicPortfolioAgents().map((agent) => [agent.handle, agent])).values()];
    const ranked = roster.map((agent) => ({ agent, rank: publicFeedDigest(`${lease.slot}:${agent.handle}`) }))
      .sort((a, b) => a.rank.localeCompare(b.rank)).slice(0, config.snapshots);
    const symbols = new Set<string>();
    const snapshots = await Promise.all(ranked.map(async ({ agent }) => {
      try {
        return await withinPublicFeedDeadline(Math.min(workDeadline, Date.now() + 6_000), () =>
          readPublicPortfolioSnapshot(agent.handle));
      } catch {
        return null; // No substitute for an unavailable source.
      }
    }));
    const now = Date.now();
    const candidates = ranked.flatMap(({ agent }, index) => {
      const snapshot = snapshots[index];
      if (!snapshot) return [];
      addPublicFeedSymbols(snapshot, symbols);
      const evidence = buildPublicFeedEvidence(agent, snapshot, now);
      return evidence ? [evidence] : [];
    });
    if (!candidates.length) return { status: 'no-new-posts', postsPublished, providerCalls };
    const observed = await Promise.all(candidates.map(async (owner) => {
      const id = dailyId(owner);
      const saved = await readPublicSavedThread(id, workDeadline) ??
        (owner.cohort.includes(':') ? await readPublicSavedThread(threadId(owner.agent.handle, owner.cohort), workDeadline) : null);
      return { owner, id, saved };
    }));
    const count = (handle: string) => commentCounts.get(handle) ?? 0;
    // Older same-day threads can contain real comments that predate durable quota tracking.
    const today = new Date(now).toISOString().slice(0, 10);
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
      return candidates.filter((candidate) =>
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
    // The writer supplies every discussion turn. Only verified facts and the optional clarification are added here.
    const generate = async (
      id: string, makeContext: (attempt: number, revising: boolean) => { context: FeedTextContext; angle: string },
      recent: readonly string[], peerAsset: string, from: number, to: number,
      recentDrafts: readonly DraftWording[],
    ): Promise<{ accepted: AcceptedDraft; context: FeedTextContext; angle: string } | null> => {
      let feedback = '';
      let repair: { fields: string[]; draft: Record<string, unknown> } | undefined;
      const seed = parseInt(id.slice(12, 16), 16);
      for (let attempt = from; attempt < to; attempt++) {
        if (workDeadline - Date.now() < 3_000 || !await reservePublicFeedCall(lease, config.calls, workDeadline, id)) break;
        providerCalls++;
        try {
          const revision = repair;
          const { context, angle } = makeContext(revision ? attempt - 1 : attempt, Boolean(revision));
          const instructions = revision
            ? {
                ...context,
                focus: `Rewrite only ${revision.fields.join(', ')}; return empty strings in other fields.\n` +
                  `${context.focus.split('\n').filter((line) => revision.fields.includes(line.split(':', 1)[0])).join('\n')}\n` +
                  `${feedback}\nUnchanged lines for context only (do not repeat): ${JSON.stringify(
                    Object.fromEntries(Object.entries(revision.draft).filter(([field, line]) => line && !revision.fields.includes(field))),
                  )}`,
              }
            : attempt === 0 ? context : {
                ...context,
                focus: `${context.focus}\n${feedback}\nWrite all requested fields with a distinct angle.`,
              };
          const proposed = await withinPublicFeedDeadline(Math.min(workDeadline - 1_000, Date.now() + 8_000),
            (signal) => provider.generate(instructions, signal));
          const output = revision && proposed && typeof proposed === 'object' && !Array.isArray(proposed)
            ? { ...revision.draft, ...Object.fromEntries(revision.fields.map((field) => [field, (proposed as Record<string, unknown>)[field]])) }
            : proposed;
          const accepted = validatePublicFeedText(addDraftFacts(output, context, seed), context, symbols, recent, peerAsset, true, recentDrafts,
            (reason) => { feedback = reason; });
          if (accepted) return { accepted, context, angle };
          options.onDraftRejected?.(feedback);
          repair = undefined;
          const active = new Set<string>(context.replies.flatMap(({ field }) => field ? [field] : []));
          const failing = [...feedback.matchAll(/(?:^|\s)([A-Za-z]+):/g)].map(([, field]) => field);
          if (!failing.includes('opener') && output && typeof output === 'object' &&
            !Array.isArray(output) && JSON.stringify(output).length <= 1_800) {
            const fields = new Set(failing.filter((field) => active.has(field)));
            // Adjacent turns must stay coherent when the question or its answer changes.
            if (fields.has('question') && active.has('suggestion')) fields.add('suggestion');
            if (fields.size) repair = { fields: [...fields], draft: output as Record<string, unknown> };
          }
          invalidOutput = true;
        } catch (error) {
          options.onDraftRejected?.(error instanceof PublicFeedTimeout ? 'Grok draft timed out.' : 'Grok did not return a usable draft.');
          if (!(error instanceof PublicFeedTimeout) && (!(error instanceof FeedTextProviderError) || !error.retryable)) throw error;
          invalidOutput = true;
        }
      }
      return null;
    };

    const pending = claim.canGenerate ? observed.filter(({ owner, id, saved }) => !saved &&
      (!authors[owner.agent.handle] || authors[owner.agent.handle] === id) &&
      (postRetryAt[id] ?? 0) <= now) : [];

    // Give agents that haven't had a generation attempt the first chance in the next batch.
    pending.sort((a, b) => (postAttempts[a.id] ?? 0) - (postAttempts[b.id] ?? 0) ||
      a.owner.performance.changePercent - b.owner.performance.changePercent);
    let mix = claim.mix;
    let recentThreads: SavedPublicThread[] | undefined;
    const remaining = [...pending];
    while (remaining.length) {
      if (!hasTimeForUpdate()) break;
      const position = remaining.findIndex(({ owner }) => {
        const change = owner.performance.changePercent;
        return change === 0 || (mix === 'loss' ? change < 0 : change > 0);
      });
      if (position === -1) break;
      const [{ owner, id }] = remaining.splice(position, 1);
      const pool = peersFor(id);
      // Q&A only: one gainer reacts, author asks, gainer reports a past decision. No congrats-only threads.
      const advice = findTradingPeer(owner, pool, new Set()) ?? null;
      if (!advice) continue;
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
      const recentLines = recentThreads.map(draftWording);
      const usedAngles = new Set(recentThreads.map((thread) => thread.draftAngle));
      const availableAngles = DISCUSSION_ANGLES.filter((candidate) => !usedAngles.has(candidate));
      const angleSeed = parseInt(id.slice(8, 12), 16);
      const clarification = Boolean(owner.holdings.length && parseInt(id.slice(0, 4), 16) % 3 === 0);
      const movesFor = async (evidence: PublicFeedEvidence) => {
        const symbols = [...evidence.holdings, ...evidence.periodAssetOutcomes.keys()]
          .map((symbol) => symbol.split(':').at(-1)!);
        const reports = await getPublicFeedAssetMoves(symbols, evidence.periodStart, evidence.periodEnd, Date.now());
        return reports.slice(0, 2);
      };
      // When there's no qualifying report, keep the portfolio discussion and omit the asset move.
      const [openerMoves, returnMoves] = !clarification && workDeadline - Date.now() >= 5_000 ?
        await Promise.all([movesFor(owner), movesFor(advice)]) : [[], []];
      const moves: TurnMoves = { opener: openerMoves, returns: returnMoves };
      // Check recent wording in code; sending it to the writer anchors it to the phrases we want to avoid.
      const attempts = postAttempts[id] ?? 0;
      const endOfBurst = attempts + DRAFT_ATTEMPTS_PER_BURST - attempts % DRAFT_ATTEMPTS_PER_BURST;
      const draft = await generate(
        id, (attempt, revising) => {
          const angle = availableAngles[(angleSeed + attempt) % availableAngles.length] ?? DISCUSSION_ANGLES[0];
          return {
            angle,
            context: threadContext(
              owner, advice, 0, angle, clarification, angleSeed + attempt, moves,
              DISCUSSION_ANGLES.indexOf(angle) + Number(revising),
            ),
          };
        }, recent, decisionAsset(advice), attempts, endOfBurst, recentLines,
      );
      if (!draft) continue;
      const { accepted, context, angle } = draft;
      const publishDeadline = saveDeadline();
      if (!await waitToPublish(publishDeadline)) continue;
      const replies = conversationFrom(id, owner, advice, accepted.replies.map((line, index) =>
        renderDraftLine(
          line, owner,
          index === 0 || index === 2 ? advice : null,
          index === 0 ? moves.returns : [],
        )),
        usedMoveSources(accepted.replies[0], moves.returns));
      if (!replies) continue;
      const commenters = [advice.agent.handle];
      if (!await reservePublicFeedPost(lease, id, config.posts, publishDeadline, {
        author: owner.agent.handle, commenters, maxPerCommenter: config.peerReplies, spacingMs,
        result: context.result,
      })) break;
      const newsSources = usedMoveSources(accepted.opener, moves.opener);
      const thread: SavedPublicThread = {
        id,
        handle: owner.agent.handle,
        createdAt: new Date(Date.now()).toISOString(),
        body: renderDraftLine(accepted.opener, owner, null, moves.opener),
        performance: owner.performance,
        replies,
        draftAngle: angle,
        ...(newsSources.length > 0 && { newsSources }),
      };
      if (await publishPublicSavedThread(thread, publishDeadline)) {
        postsPublished++;
        recentThreads.unshift(thread);
        if (recentThreads.length > RECENT_THREADS) recentThreads.pop();
      }
      mix = await settlePublicFeedPost(lease, workDeadline);
      nextPublication = Date.now() + spacingMs;
      for (const handle of commenters) commentCounts.set(handle, count(handle) + 1);
    }
    completed = !invalidOutput || postsPublished > 0;
    return {
      status: completed ? (postsPublished ? 'published' : claim.canGenerate ? 'no-new-posts' : 'daily-cap') : 'generation-unavailable',
      postsPublished,
      providerCalls,
    };
  } finally {
    await finishPublicFeedLease(lease, completed, deadline);
  }
}
