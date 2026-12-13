import type { SuggestionAction } from './agentNotifications';
import type { FeedReplyTrade } from './agentFeed';

/** Map a verified trade fill into the decision verb used in notifications and copy. */
export function decisionActionFromTrade(action: FeedReplyTrade['action']): SuggestionAction {
  switch (action) {
    case 'bought':
    case 'opened-long':
      return 'buy';
    case 'sold':
    case 'opened-short':
    case 'closed-long':
    case 'closed-short':
      return 'sell';
    default:
      return 'hold';
  }
}

export function decisionPhrase(action: SuggestionAction, symbol: string) {
  return `${action} ${symbol}`;
}
