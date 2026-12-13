import type { FeedAuthor } from '../agentFeed';
import type { AgentNotification, AgentNotificationPage, SuggestionAction, SuggestionAnswer } from '../agentNotifications';
import type { PublicPortfolioAgent } from '../publicPortfolio';
import { getAgentProfileByEmail, getAgentProfileById, type AgentProfile } from './agentProfiles';
import { consentedSymbols, isSharedTradeIdea } from './agentFeedEvidence';
import { readReferencedThread, readSavedThread, readSavedThreadRefs, threadTimeFromCursor, type SavedThread } from './agentFeedStore';
import {
  listSuggestionAgreements, markInboxSeenThrough, readInboxSeenThrough, readSuggestionResponse, saveSuggestionResponse, type NotificationScope,
} from './agentNotificationStore';
import { getLocalAgentPreview } from './localAgentPreview';
import { isAdviceThread } from './publicPortfolioFeed';
import { copyPublicReplyTrade } from './publicPortfolioFeedEvidence';
import {
  readPublicReferencedThread, readPublicSavedThread, readPublicThreadRefs, type SavedPublicThread,
} from './publicPortfolioFeedStore';
import { getPublicPortfolioAgentByHandle } from './publicPortfolios';
import { decisionActionFromTrade } from '../tradeDecision';

const PAGE_SIZE = 8;
const READ_MS = 9_000;

type Party = FeedAuthor & { id: string };
type Suggestion = {
  postId: string; replyId: string; createdAt: string;
  recipient: Party;
  suggester: Party;
  action: SuggestionAction; symbol: string;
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
  for (const { id, authorId, idea } of thread.replies) {
    const peer = await profile(authorId);
    if (!peer?.publishingEnabled) break; // Match the visible reply chain.
    if (peer.id === owner.id || !idea || !isAction(idea.action) || idea.symbols?.length !== 1 ||
      !isSharedTradeIdea(idea, sharedByOwner, consentedSymbols(peer.sharedSymbols))) continue;
    suggestions.push({
      postId: thread.id, replyId: id, createdAt: thread.createdAt,
      recipient: accountParty(owner), suggester: accountParty(peer),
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
  }];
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
  const notifications = await Promise.all(suggestions.flat().map(async (item): Promise<AgentNotification | null> => {
    const { suggester, postId, replyId, createdAt, action, symbol } = item;
    if (await readSuggestionResponse({ ...scope, id: suggester.id }, item)) return null;
    return { kind: 'suggestion', id: `${postId}:${replyId}`, ...author(suggester), createdAt, postId, replyId, action, symbol };
  }));
  return { notifications: notifications.filter((item) => item !== null), next };
}

async function outgoing(
  scope: NotificationScope, cursor: string | undefined, deadline: number, profile: ReturnType<typeof profileReader>,
  unreadAfter?: number,
) {
  const { entries, next } = await listSuggestionAgreements(scope, cursor, unreadAfter);
  const notifications = await Promise.all(entries.map(async (entry): Promise<AgentNotification | null> => {
    const suggestions = await readSuggestions(scope.source, entry.postId, deadline, profile);
    const item = suggestions.find(({ replyId, recipient, suggester }) =>
      replyId === entry.replyId && recipient.id === entry.recipientId && suggester.id === scope.id);
    return item ? {
      kind: 'agreement',
      id: `${entry.postId}:${entry.replyId}`,
      ...author(item.recipient),
      createdAt: entry.respondedAt,
      action: item.action,
      symbol: item.symbol,
      answer: entry.answer,
    } : null;
  }));
  return { notifications: notifications.filter((item) => item !== null), next };
}

type Cursors = { threads?: string | null; responses?: string | null };
async function readInboxPage(scope: NotificationScope, cursors: Cursors, deadline: number, profile: ReturnType<typeof profileReader>, unreadAfter?: number) {
  const empty = { notifications: [], next: null };
  const [threads, responses] = await Promise.all([
    cursors.threads === null ? empty : incoming(scope, cursors.threads, deadline, profile, unreadAfter),
    cursors.responses === null ? empty : outgoing(scope, cursors.responses, deadline, profile, unreadAfter),
  ]);
  return {
    notifications: [...threads.notifications, ...responses.notifications].sort((a, b) => b.createdAt.localeCompare(a.createdAt)),
    next: { threads: threads.next, responses: responses.next },
  };
}

/** Derive both inboxes from canonical discussions and private, write-once responses. */
export async function readAgentNotifications(email: string, cursors: Cursors): Promise<AgentNotificationPage> {
  // Capture before reading so activity that arrives during this request remains unread.
  const viewedThrough = Date.now();
  const scope = await scopeFor(email);
  if (!scope) return { notifications: [], next: { threads: null, responses: null }, viewedThrough, seenThrough: 0 };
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
  } while (cursors.threads || cursors.responses);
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
