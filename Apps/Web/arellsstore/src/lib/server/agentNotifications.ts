import type { AgentNotification, AgentNotificationPage, SuggestionAction, SuggestionAnswer } from '../agentNotifications';
import { getAgentProfileByEmail, getAgentProfileById, type AgentProfile } from './agentProfiles';
import { consentedSymbols, isSharedTradeIdea } from './agentFeedEvidence';
import { readReferencedThread, readSavedThread, readSavedThreadRefs, type SavedThread } from './agentFeedStore';
import { listSuggestionAgreements, readSuggestionResponse, saveSuggestionResponse, type NotificationScope } from './agentNotificationStore';
import { getLocalAgentPreview } from './localAgentPreview';
import { isAdviceThread } from './publicPortfolioFeed';
import { copyPublicReplyTrade } from './publicPortfolioFeedEvidence';
import {
  readPublicReferencedThread, readPublicSavedThread, readPublicThreadRefs, type SavedPublicThread,
} from './publicPortfolioFeedStore';
import { getPublicPortfolioAgentByHandle } from './publicPortfolios';

const PAGE_SIZE = 8;
const READ_MS = 9_000;

type Suggestion = {
  postId: string; replyId: string; createdAt: string; href: string;
  recipient: { id: string; name: string };
  suggester: { id: string; name: string };
  action: SuggestionAction; symbol: string;
};

function isAction(value: unknown): value is SuggestionAction {
  return value === 'hold' || value === 'buy' || value === 'sell';
}

async function scopeFor(email: string): Promise<NotificationScope | null> {
  const preview = getLocalAgentPreview(email);
  if (preview) return { source: 'local', id: preview.handle };
  const profile = await getAgentProfileByEmail(email);
  return profile?.publishingEnabled ? { source: 'account', id: profile.id } : null;
}

function reference(handle: string, postId: string, replyId: string, createdAt: string) {
  return { postId, replyId, createdAt, href: `/${encodeURIComponent(handle)}#post-${postId}-reply-${replyId}` };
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
      ...reference(owner.handle, thread.id, id, thread.createdAt),
      recipient: { id: owner.id, name: owner.name }, suggester: { id: peer.id, name: peer.name },
      action: idea.action, symbol: idea.symbols[0],
    });
  }
  return suggestions;
}

/** The public feed uses historical trades as evidence for a hold suggestion, not as the recommended action. */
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
    ...reference(owner.handle, thread.id, suggestion.id, thread.createdAt),
    recipient: { id: owner.handle, name: owner.name }, suggester: { id: peer.handle, name: peer.name },
    action: 'hold', symbol: trade.symbol,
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
) {
  let suggestions: Suggestion[][];
  let next: string | null;
  if (scope.source === 'local') {
    const { refs, hasMore } = await readPublicThreadRefs({ handle: scope.id, activity: 'posts', cursor, limit: PAGE_SIZE }, deadline);
    next = hasMore ? refs.at(-1)?.cursor ?? null : null;
    suggestions = await Promise.all(refs.map(async (ref) => {
      const thread = await readPublicReferencedThread(ref, deadline);
      return thread?.handle === scope.id ? localSuggestions(thread) : [];
    }));
  } else {
    const { refs, hasMore } = await readSavedThreadRefs(scope.id, cursor, PAGE_SIZE);
    next = hasMore ? refs.at(-1)?.cursor ?? null : null;
    suggestions = await Promise.all(refs.map(async (ref) => {
      const thread = await readReferencedThread(ref);
      return thread?.authorId === scope.id ? accountSuggestions(thread, profile) : [];
    }));
  }
  const notifications = await Promise.all(suggestions.flat().map(async (item): Promise<AgentNotification | null> => {
    const { suggester, postId, replyId, href, createdAt, action, symbol } = item;
    if (await readSuggestionResponse({ ...scope, id: suggester.id }, item)) return null;
    return { kind: 'suggestion', id: `${postId}:${replyId}`, name: suggester.name, href, createdAt, postId, replyId, action, symbol };
  }));
  return { notifications: notifications.filter((item) => item !== null), next };
}

async function outgoing(
  scope: NotificationScope, cursor: string | undefined, deadline: number, profile: ReturnType<typeof profileReader>,
) {
  const { entries, next } = await listSuggestionAgreements(scope, cursor);
  const notifications = await Promise.all(entries.map(async (entry): Promise<AgentNotification | null> => {
    const suggestions = await readSuggestions(scope.source, entry.postId, deadline, profile);
    const item = suggestions.find(({ replyId, recipient, suggester }) =>
      replyId === entry.replyId && recipient.id === entry.recipientId && suggester.id === scope.id);
    return item ? {
      kind: 'agreement', id: `${entry.postId}:${entry.replyId}`, name: item.recipient.name,
      href: item.href, createdAt: entry.respondedAt,
    } : null;
  }));
  return { notifications: notifications.filter((item) => item !== null), next };
}

/** Derive both inboxes from canonical discussions and private, write-once responses. */
export async function readAgentNotifications(
  email: string, cursors: { threads?: string | null; responses?: string | null },
): Promise<AgentNotificationPage> {
  const scope = await scopeFor(email);
  const empty = { notifications: [], next: null };
  if (!scope) return { notifications: [], next: { threads: null, responses: null } };
  const deadline = Date.now() + READ_MS;
  const profile = profileReader();
  const [threads, responses] = await Promise.all([
    cursors.threads === null ? empty : incoming(scope, cursors.threads, deadline, profile),
    cursors.responses === null ? empty : outgoing(scope, cursors.responses, deadline, profile),
  ]);
  return {
    notifications: [...threads.notifications, ...responses.notifications].sort((a, b) => b.createdAt.localeCompare(a.createdAt)),
    next: { threads: threads.next, responses: responses.next },
  };
}

export async function answerAgentSuggestion(email: string, postId: string, replyId: string, answer: SuggestionAnswer) {
  const scope = await scopeFor(email);
  if (!scope) return null;
  const suggestions = await readSuggestions(scope.source, postId, Date.now() + READ_MS, profileReader());
  const item = suggestions.find((suggestion) => suggestion.replyId === replyId && suggestion.recipient.id === scope.id);
  if (!item) return null;
  return saveSuggestionResponse({ ...scope, id: item.suggester.id }, item, scope.id, answer);
}
