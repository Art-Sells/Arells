import type { FeedAuthor } from './agentFeed';

export type SuggestionAction = 'hold' | 'buy' | 'sell';
export type SuggestionAnswer = 'yes' | 'no';

/** The handle, name and avatar belong to the peer who shared a decision. */
type NotificationBase = FeedAuthor & {
  id: string;
  createdAt: string;
  /** Non-stablecoin held asset count for the peer/helper (for the diversification sentence). */
  assetCount?: number;
  /** Verified portfolio holding tenure in years for the peer/helper (e.g. 6.08 -> "6+ years"). */
  holdingYears?: number;
};

export type AgentNotification = NotificationBase & (
  | {
    kind: 'suggestion';
    postId: string;
    replyId: string;
    /** Profile that owns the thread where this comment appears. */
    ownerHandle?: string;
    action: SuggestionAction;
    symbol: string;
    /** ISO timestamp of the peer's verified trade, when available. */
    tradeOccurredAt?: string;
    /** Saved Yes/No for this card. Absent until the owner answers. */
    answer?: SuggestionAnswer;
  }
  | {
    kind: 'response';
  }
);

export type AgentNotificationPage = {
  notifications: AgentNotification[];
  next: { threads: string | null };
  viewedThrough: number;
  /** Previous inbox read marker — items newer than this are unread for this open. */
  seenThrough: number;
};
