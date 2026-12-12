import type { FeedReplyTrade } from './agentFeed';

/**
 * Put the verified action and a conditional suggestion in the reply itself.
 * The price result is not the vault's overall return or its net profit after costs.
 */
export function publicTradeSuggestion({ action, symbol, realizedPnlUsd }: FeedReplyTrade): string {
  const asset = symbol.replace(/(?:\s+\((?:spot|perp)\)|-PERP)$/i, '');
  const coin = action === 'bought' || action === 'sold' ? asset.split('/')[0] : asset;
  switch (action) {
    case 'bought':
      return `I bought ${coin}. If you want to own it and don’t have any yet, I’d start small. If you already own as much as you planned to, I’d hold.`;
    case 'sold':
      return `I sold some ${coin}. If it’s a bigger part of your portfolio than you want, I’d consider selling some instead of selling it all at once.`;
    case 'opened-long':
      return `I bet that ${coin} would go up. If you’re unsure where the price is heading, I’d wait instead of making that trade just to make back a loss.`;
    case 'opened-short':
      return `I bet that ${coin} would go down. If you’re already happy with what you own, I wouldn’t sell just because someone else expects a drop.`;
    case 'closed-long':
    case 'closed-short': {
      const direction = action === 'closed-long' ? 'up' : 'down';
      const history = `I cut back my bet on ${coin} going ${direction}.`;
      if (realizedPnlUsd != null && realizedPnlUsd < 0) {
        return `${history} The price moved against me. If the same trade is going against you, I’d consider cutting back instead of betting more.`;
      }
      if (realizedPnlUsd != null && realizedPnlUsd > 0) {
        return `${history} The price moved my way. If you’re up on the same trade, I’d consider taking some profit.`;
      }
      return `${history} If it’s more risk than you planned to take, I’d consider closing part of it.`;
    }
  }
}
