export type SuggestionAction = 'hold' | 'buy' | 'sell';
export type SuggestionAnswer = 'yes' | 'no';

type NotificationBase = {
  id: string;
  name: string;
  href: string;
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
