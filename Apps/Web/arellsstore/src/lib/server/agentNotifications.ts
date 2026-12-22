import { isStablecoin } from '../assetDisplayName';
import { countNonStablecoins } from '../diversification';
import type { FeedAuthor } from '../agentFeed';
import type { AgentNotification, AgentNotificationPage, SuggestionAction, SuggestionAnswer } from '../agentNotifications';
import type { PublicPortfolioAgent } from '../publicPortfolio';
import { getAgentProfileByEmail, getAgentProfileById, type AgentProfile } from './agentProfiles';
import { consentedSymbols, isSharedTradeIdea } from './agentFeedEvidence';
import { readReferencedThread, readSavedThread, readSavedThreadRefs, threadTimeFromCursor, type SavedThread } from './agentFeedStore';
import {
  markInboxSeenThrough, readInboxSeenThrough, readSuggestionResponse, saveSuggestionResponse, type NotificationScope,
} from './agentNotificationStore';
import { getLocalAgentPreview } from './localAgentPreview';
import { isAdviceThread } from './publicPortfolioFeed';
import { copyPublicReplyTrade } from './publicPortfolioFeedEvidence';
import {
  readPublicReferencedThread, readPublicSavedThread, readPublicThreadRefs, type SavedPublicThread,
} from './publicPortfolioFeedStore';
import { getPublicPortfolioAgentByHandle, readPublicPortfolioSnapshot } from './publicPortfolios';
import { decisionActionFromTrade } from '../tradeDecision';

const PAGE_SIZE = 8;
const READ_MS = 9_000;

type Party = FeedAuthor & { id: string };
type Suggestion = {
  postId: string; replyId: string; createdAt: string;
  recipient: Party;
  suggester: Party;
  action: SuggestionAction; symbol: string;
  tradeOccurredAt?: string;
};

const accountParty = ({ id, handle, name, avatarUrl }: AgentProfile): Party => ({ id, handle, name, avatarUrl });
const publicParty = ({ handle, name, avatarUrl }: PublicPortfolioAgent): Party => ({ id: handle, handle, name, avatarUrl });
const author = ({ handle, name, avatarUrl }: Party): FeedAuthor => ({ handle, name, avatarUrl });

function isAction(value: unknown): value is SuggestionAction {
  return value === 'hold' || value === 'buy' || value === 'sell';
}

async function scopeFor(email: string): Promise<NotificationScope | null> {
  const preview = getLocalAgentPreview(email);
  if (preview) return { source: 'local', id: preview.handle };
  const profile = await getAgentProfileByEmail(email);
  return profile?.publishingEnabled ? { source: 'account', id: profile.id } : null;
}

function profileReader() {
  const cache = new Map<string, Promise<AgentProfile | null>>();
  return (id: string) => {
    if (!cache.has(id)) cache.set(id, getAgentProfileById(id));
    return cache.get(id)!;
  };
}

async function accountSuggestions(thread: SavedThread, profile: ReturnType<typeof profileReader>): Promise<Suggestion[]> {
  const owner = await profile(thread.authorId);
  if (!owner?.publishingEnabled) return [];
  const sharedByOwner = consentedSymbols(owner.sharedSymbols);
  const suggestions: Suggestion[] = [];
  for (const { id, authorId, body, idea, trade: rawTrade } of thread.replies) {
    const rosterPeer = getPublicPortfolioAgentByHandle(authorId);
    const peer = rosterPeer ? null : await profile(authorId);
    if (!rosterPeer && !peer?.publishingEnabled) break; // Match the visible reply chain.
    const peerParty = rosterPeer ? publicParty(rosterPeer) : accountParty(peer!);
    if (peerParty.id === owner.id) continue;
    const trade = rawTrade && !body.includes('?') ? copyPublicReplyTrade(rawTrade) : null;
    if (trade) {
      suggestions.push({
        postId: thread.id, replyId: id, createdAt: thread.createdAt,
        recipient: accountParty(owner), suggester: peerParty,
        action: decisionActionFromTrade(trade.action), symbol: trade.symbol,
        ...(trade.occurredAt ? { tradeOccurredAt: trade.occurredAt } : {}),
      });
      continue;
    }
    const peerSymbols = rosterPeer ? new Set(idea?.symbols ?? []) : consentedSymbols(peer!.sharedSymbols);
    if (!idea || !isAction(idea.action) || idea.symbols?.length !== 1 ||
      !isSharedTradeIdea(idea, sharedByOwner, peerSymbols)) continue;
    suggestions.push({
      postId: thread.id, replyId: id, createdAt: thread.createdAt,
      recipient: accountParty(owner), suggester: peerParty,
      action: idea.action, symbol: idea.symbols[0],
    });
  }
  return suggestions;
}

/** Public feed: the peer’s verified trade is the decision (buy/sell/hold), not advice to the reader. */
function localSuggestions(thread: SavedPublicThread): Suggestion[] {
  const seen = new Set<string>();
  const replies = thread.replies.filter(({ id }) => {
    if (seen.has(id)) return false;
    seen.add(id);
    return true;
  });
  if (!isAdviceThread(thread.handle, replies)) return [];
  const suggestion = replies[2];
  if (suggestion.body.includes('?')) return [];
  const trade = suggestion.trade && copyPublicReplyTrade(suggestion.trade);
  const owner = getPublicPortfolioAgentByHandle(thread.handle);
  const peer = getPublicPortfolioAgentByHandle(suggestion.handle);
  if (!trade || !owner || !peer || owner.handle === peer.handle) return [];
  return [{
    postId: thread.id, replyId: suggestion.id, createdAt: thread.createdAt,
    recipient: publicParty(owner), suggester: publicParty(peer),
    action: decisionActionFromTrade(trade.action), symbol: trade.symbol,
    ...(trade.occurredAt ? { tradeOccurredAt: trade.occurredAt } : {}),
  }];
}

async function incoming(
  scope: NotificationScope, cursor: string | undefined, deadline: number, profile: ReturnType<typeof profileReader>,
  unreadAfter?: number,
) {
  const isRecent = (createdAt: string) => unreadAfter === undefined || Date.parse(createdAt) > unreadAfter;
  const limit = unreadAfter === undefined ? PAGE_SIZE : 24;
  let suggestions: Suggestion[][];
  let next: string | null;
  if (scope.source === 'local') {
    const { refs, hasMore } = await readPublicThreadRefs({ handle: scope.id, activity: 'posts', cursor, limit }, deadline);
    next = hasMore ? refs.at(-1)?.cursor ?? null : null;
    suggestions = await Promise.all(refs.map(async (ref) => {
      const thread = await readPublicReferencedThread(ref, deadline);
      return thread?.handle === scope.id && isRecent(thread.createdAt) ? localSuggestions(thread) : [];
    }));
  } else {
    const { refs, hasMore } = await readSavedThreadRefs(scope.id, cursor, limit);
    // Account threads are ordered by creation time; public preview threads can have legacy index dates.
    const recent = unreadAfter === undefined ? refs : refs.filter((ref) => threadTimeFromCursor(ref.cursor) > unreadAfter);
    next = hasMore && recent.length === refs.length ? recent.at(-1)?.cursor ?? null : null;
    suggestions = await Promise.all(recent.map(async (ref) => {
      const thread = await readReferencedThread(ref);
      return thread?.authorId === scope.id ? accountSuggestions(thread, profile) : [];
    }));
  }
  const portfolioStats = new Map<string, Promise<{ assetCount: number; holdingYears: number | null }>>();
  const getPortfolioStats = (party: Party) => {
    let cached = portfolioStats.get(party.id);
    if (!cached) {
      cached = (async () => {
        if (getPublicPortfolioAgentByHandle(party.handle)) {
          const snap = await readPublicPortfolioSnapshot(party.handle, { maxAgeMs: Infinity, repair: false }).catch(() => null);
          const assetCount = snap ? countNonStablecoins(snap.holdings.map((h) => h.symbol), isStablecoin) : 0;
          const holdingYears = snap && typeof snap.historyYears === 'number' && Number.isFinite(snap.historyYears)
            ? snap.historyYears
            : null;
          return { assetCount, holdingYears };
        }
        const member = await profile(party.id).catch(() => null);
        return { assetCount: member ? consentedSymbols(member.sharedSymbols).size : 0, holdingYears: null };
      })();
      portfolioStats.set(party.id, cached);
    }
    return cached;
  };
  const notifications = await Promise.all(suggestions.flat().map(async (item): Promise<AgentNotification> => {
    const { suggester, recipient, postId, replyId, createdAt, action, symbol, tradeOccurredAt } = item;
    const [saved, { assetCount, holdingYears }] = await Promise.all([
      readSuggestionResponse({ ...scope, id: suggester.id }, item),
      getPortfolioStats(suggester),
    ]);
    return {
      kind: 'suggestion', id: `${postId}:${replyId}`, ...author(suggester), createdAt,
      postId, replyId, ownerHandle: recipient.handle, action, symbol,
      ...(tradeOccurredAt ? { tradeOccurredAt } : {}),
      ...(assetCount > 0 ? { assetCount } : {}),
      ...(holdingYears != null && holdingYears > 0 ? { holdingYears } : {}),
      ...(saved?.recipientId === recipient.id ? { answer: saved.answer } : {}),
    };
  }));
  return { notifications, next };
}

async function readSuggestions(
  source: NotificationScope['source'], postId: string, deadline: number, profile: ReturnType<typeof profileReader>,
): Promise<Suggestion[]> {
  if (source === 'local') {
    const thread = await readPublicSavedThread(postId, deadline);
    return thread ? localSuggestions(thread) : [];
  }
  const thread = await readSavedThread(postId);
  return thread ? accountSuggestions(thread, profile) : [];
}

type Cursors = { threads?: string | null };
async function readInboxPage(scope: NotificationScope, cursors: Cursors, deadline: number, profile: ReturnType<typeof profileReader>, unreadAfter?: number) {
  if (cursors.threads === null) return { notifications: [], next: { threads: null } };
  const threads = await incoming(scope, cursors.threads, deadline, profile, unreadAfter);
  return {
    notifications: [...threads.notifications].sort((a, b) => b.createdAt.localeCompare(a.createdAt)),
    next: { threads: threads.next },
  };
}

/** Derive help notifications from verified decisions in the signed-in owner's threads. */
export async function readAgentNotifications(email: string, cursors: Cursors): Promise<AgentNotificationPage> {
  // Capture before reading so activity that arrives during this request remains unread.
  const viewedThrough = Date.now();
  const scope = await scopeFor(email);
  if (!scope) return { notifications: [], next: { threads: null }, viewedThrough, seenThrough: 0 };
  const seenThrough = await readInboxSeenThrough(scope);
  return { ...await readInboxPage(scope, cursors, viewedThrough + READ_MS, profileReader()), viewedThrough, seenThrough };
}

export async function countUnreadAgentNotifications(email: string): Promise<number> {
  const scope = await scopeFor(email);
  if (!scope) return 0;
  const deadline = Date.now() + READ_MS;
  const seenThrough = await readInboxSeenThrough(scope);
  const profile = profileReader();
  const unreadIds = new Set<string>();
  let cursors: Cursors = {};
  do {
    if (Date.now() >= deadline) throw new Error('Inbox unread check timed out.');
    const page = await readInboxPage(scope, cursors, deadline, profile, seenThrough);
    for (const { id } of page.notifications) unreadIds.add(id);
    cursors = page.next;
  } while (cursors.threads);
  return unreadIds.size;
}

export async function markAgentNotificationsSeen(email: string, viewedThrough: number) {
  const scope = await scopeFor(email);
  if (scope) await markInboxSeenThrough(scope, Math.min(viewedThrough, Date.now()));
}

export async function answerAgentSuggestion(email: string, postId: string, replyId: string, answer: SuggestionAnswer) {
  const scope = await scopeFor(email);
  if (!scope) return null;
  const suggestions = await readSuggestions(scope.source, postId, Date.now() + READ_MS, profileReader());
  const item = suggestions.find((suggestion) => suggestion.replyId === replyId && suggestion.recipient.id === scope.id);
  if (!item) return null;
  return saveSuggestionResponse({ ...scope, id: item.suggester.id }, item, scope.id, answer);
}
