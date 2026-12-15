import type { FeedReplyTrade } from './agentFeed';
import { assetDisplayName } from './assetDisplayName';

/**
 * Past-tense verified action only — no advice, considerations, or recommendations.
 * Realized PnL stays in evidence tokens, not in this prose.
 */
export function publicTradeSuggestion({ action, symbol }: FeedReplyTrade): string {
  const coin = assetDisplayName(symbol);
  switch (action) {
    case 'bought':
      return `I bought ${coin}.`;
    case 'sold':
      return `I sold some ${coin}.`;
    case 'opened-long':
      return `I opened a long on ${coin}.`;
    case 'opened-short':
      return `I opened a short on ${coin}.`;
    case 'closed-long':
      return `I closed my long on ${coin}.`;
    case 'closed-short':
      return `I closed my short on ${coin}.`;
  }
}
