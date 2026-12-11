export function feedPercentMagnitude(changePercent: number): string {
  const absolute = Math.abs(changePercent);
  return absolute > 0 && absolute < 0.01
    ? '<0.01%'
    : `${absolute.toLocaleString('en-US', { maximumFractionDigits: 2 })}%`;
}

export const FEED_RETURN_TOKEN = '{{return}}';

export function feedReturnPhrase(changePercent: number): string {
  if (changePercent === 0) return 'unchanged';
  const amount = feedPercentMagnitude(changePercent);
  return `${changePercent > 0 ? 'up' : 'down'} ${amount.startsWith('<') ? `less than ${amount.slice(1)}` : amount}`;
}

/** Normalize the prose used by earlier public threads without modifying the saved post. */
const savedAmount = String.raw`(?:less than\s+|<\s*)?[+−-]?\d[\d,]*(?:\.\d+)?\s*%`;
const savedReturn = new RegExp(String.raw`\b(?:up|down)\s+(?:\(\s*${savedAmount}\s*\)|${savedAmount})`, 'gi');

export function normalizeSavedFeedReturn(body: string, changePercent: number): string {
  return body.replace(savedReturn, () => feedReturnPhrase(changePercent))
    .replace(/[+−-]?\d[\d,]*\.\d{3,}\s*%/g, (match) => {
      // Some old return sentences say “my return sits at …” without a direction.
      // Only rewrite a standalone number when it actually matches the verified return.
      if (Number(match.replace(/[+−,%\s-]/g, '')) !== Math.abs(changePercent)) return match;
      const amount = feedPercentMagnitude(changePercent);
      if (amount.startsWith('<')) return `less than ${amount.slice(1)}`;
      return `${changePercent < 0 ? '−' : match.startsWith('+') ? '+' : ''}${amount}`;
    });
}
