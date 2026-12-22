/**
 * Closing diversification + holding-tenure sentence on a public or member thread's last reply,
 * plus shared formatting for notifications.
 */
const TRAILING_SENTENCE = /\s*Diversifying in \d+ assets?(?: and holding for [^.]+)? helped\.?$/i;

/** Formats verified portfolio tenure in years into plain prose (e.g. "6+ years", "3 years", "8 months"). */
export function formatHoldingDuration(historyYears: number | null | undefined): string {
  if (historyYears == null || !Number.isFinite(historyYears) || historyYears <= 0) return '';
  // StockFit ETF price history is fetched with a ~6-year window (2220 days), so >= 5.95y is 6+ years.
  if (historyYears >= 5.95) return '6+ years';
  if (historyYears >= 1) {
    const years = Math.floor(historyYears);
    return years === 1 ? '1 year' : `${years} years`;
  }
  const months = Math.max(1, Math.round(historyYears * 12));
  return months === 1 ? '1 month' : `${months} months`;
}

export function diversificationSentence(assetCount: number, historyYears?: number | null): string {
  const n = Math.floor(assetCount);
  const assets = `${n} ${n === 1 ? 'asset' : 'assets'}`;
  const duration = formatHoldingDuration(historyYears);
  return duration
    ? `Diversifying in ${assets} and holding for ${duration} helped.`
    : `Diversifying in ${assets} helped.`;
}

/**
 * Replaces any saved diversification sentence with one for the current non-stablecoin holding count
 * and verified holding tenure. Saved text is rewritten at read time so stale counts do not persist.
 * With no known count, the body is returned unchanged.
 */
export function withDiversificationSentence(
  body: string,
  assetCount: number | undefined,
  historyYears?: number | null,
): string {
  if (!assetCount || !Number.isFinite(assetCount) || assetCount < 1) return body;
  const base = body.trim().replace(TRAILING_SENTENCE, '');
  const sentence = diversificationSentence(assetCount, historyYears);
  if (!base) return sentence;
  const ended = /[.!?]$/.test(base) ? base : `${base}.`;
  return `${ended} ${sentence}`;
}

/** Count of distinct non-stablecoin symbols. Stablecoins are cash-like and are not diversification. */
export function countNonStablecoins(symbols: readonly string[], isStablecoin: (symbol: string) => boolean): number {
  return new Set(
    symbols.map((s) => s.trim().toUpperCase()).filter((s) => s && !isStablecoin(s)),
  ).size;
}
