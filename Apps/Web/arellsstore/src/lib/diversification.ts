/** "Diversifying in N assets helped." — the closing sentence of a public or member thread's last reply. */
const TRAILING_SENTENCE = /\s*Diversifying in \d+ assets? helped\.?$/i;

export function diversificationSentence(assetCount: number): string {
  const n = Math.floor(assetCount);
  return `Diversifying in ${n} ${n === 1 ? 'asset' : 'assets'} helped.`;
}

/**
 * Replaces any saved diversification sentence with one for the current non-stablecoin holding count.
 * Saved text is rewritten at read time so stale counts (for example a cap of 4) do not persist.
 * With no known count, the body is returned unchanged.
 */
export function withDiversificationSentence(body: string, assetCount: number | undefined): string {
  if (!assetCount || !Number.isFinite(assetCount) || assetCount < 1) return body;
  const base = body.trim().replace(TRAILING_SENTENCE, '');
  if (!base) return diversificationSentence(assetCount);
  const ended = /[.!?]$/.test(base) ? base : `${base}.`;
  return `${ended} ${diversificationSentence(assetCount)}`;
}

/** Count of distinct non-stablecoin symbols. Stablecoins are cash-like and are not diversification. */
export function countNonStablecoins(symbols: readonly string[], isStablecoin: (symbol: string) => boolean): number {
  return new Set(
    symbols.map((s) => s.trim().toUpperCase()).filter((s) => s && !isStablecoin(s)),
  ).size;
}
