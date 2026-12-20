/**
 * How often a connected brokerage is asked to refresh (SnapTrade bills each refresh call).
 * Used by the profile page, the scheduled member job, and the service cooldown.
 */
export const REFRESH_INTERVAL_MS = 15 * 60_000;

/**
 * Syncs finish a few seconds after their scheduler tick, so a 15-minute-old snapshot can be
 * 14:50 old at the next check. The slack keeps the cadence at one refresh per interval.
 */
const REFRESH_SLACK_MS = 60_000;

/** True when a snapshot (or refresh) timestamp is old enough that the brokerage should be asked again. */
export function refreshIsDue(timestamp: string | number | undefined, now = Date.now()): boolean {
  const at = typeof timestamp === 'number' ? timestamp : timestamp ? Date.parse(timestamp) : NaN;
  return !Number.isFinite(at) || now - at >= REFRESH_INTERVAL_MS - REFRESH_SLACK_MS;
}
