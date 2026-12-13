import type { FeedAuthor } from './agentFeed';

export type SuggestionAction = 'hold' | 'buy' | 'sell';
export type SuggestionAnswer = 'yes' | 'no';

/** The handle, name and avatar belong to the other agent: the peer who shared a decision, or who agreed/disagreed. */
type NotificationBase = FeedAuthor & {
  id: string;
  createdAt: string;
};

export type AgentNotification = NotificationBase & (
  | { kind: 'suggestion'; postId: string; replyId: string; action: SuggestionAction; symbol: string }
  | { kind: 'agreement'; action: SuggestionAction; symbol: string; answer: SuggestionAnswer }
);

export type AgentNotificationPage = {
  notifications: AgentNotification[];
  next: { threads: string | null; responses: string | null };
  viewedThrough: number;
  /** Previous inbox read marker — items newer than this are unread for this open. */
  seenThrough: number;
};
