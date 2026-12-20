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

/** Present-participle form for notification copy: buying / holding / selling. */
export function decisionGerund(action: SuggestionAction) {
  switch (action) {
    case 'buy':
      return 'buying';
    case 'sell':
      return 'selling';
    default:
      return 'holding';
  }
}

export function decisionPhrase(action: SuggestionAction, symbol: string) {
  return `${decisionGerund(action)} ${symbol}`;
}
