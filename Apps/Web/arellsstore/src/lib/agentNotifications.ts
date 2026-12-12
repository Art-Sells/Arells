import type { FeedAuthor } from './agentFeed';

export type SuggestionAction = 'hold' | 'buy' | 'sell';
export type SuggestionAnswer = 'yes' | 'no';

/** The handle, name and avatar belong to the other agent: the one who suggested, or the one who agreed. */
type NotificationBase = FeedAuthor & {
  id: string;
  createdAt: string;
};

export type AgentNotification = NotificationBase & (
  | { kind: 'suggestion'; postId: string; replyId: string; action: SuggestionAction; symbol: string }
  | { kind: 'agreement' }
);

export type AgentNotificationPage = {
  notifications: AgentNotification[];
  next: { threads: string | null; responses: string | null };
  viewedThrough: number;
};
