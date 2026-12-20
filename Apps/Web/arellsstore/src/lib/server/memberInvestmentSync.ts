import { listAllAgentProfiles, shareSyncedHoldingsByDefault } from './agentProfiles';
import {
  readInvestmentConnectionStatus, readInvestmentSnapshot, syncInvestmentSnapshot,
} from './investments';
import { refreshIsDue } from './investments/refreshInterval';

export type MemberSyncResult = {
  checked: number;
  withConnection: number;
  due: number;
  synced: number;
  failed: number;
  stoppedForTime: boolean;
};

/**
 * Scheduled job: for every member with an active brokerage connection whose snapshot is older than
 * 15 minutes, ask the brokerage to refresh and re-read positions, then update their shared holdings.
 * Runs without anyone signed in.
 */
export async function syncMemberInvestmentSnapshots(options: { maxWorkMs: number }): Promise<MemberSyncResult> {
  const started = Date.now();
  const profiles = await listAllAgentProfiles(1000);
  const result: MemberSyncResult = {
    checked: profiles.length, withConnection: 0, due: 0, synced: 0, failed: 0, stoppedForTime: false,
  };
  for (const profile of profiles) {
    if (Date.now() - started > options.maxWorkMs) {
      result.stoppedForTime = true;
      break;
    }
    const status = await readInvestmentConnectionStatus(profile.email).catch(() => null);
    if (!status?.connections.some((connection) => connection.status !== 'disabled')) continue;
    result.withConnection++;

    const snapshot = await readInvestmentSnapshot(profile.email).catch(() => null);
    if (!refreshIsDue(snapshot?.updatedAt)) continue;
    result.due++;

    try {
      await syncInvestmentSnapshot(profile.email, { refresh: true });
      await shareSyncedHoldingsByDefault(profile.email);
      result.synced++;
    } catch {
      result.failed++;
    }
  }
  return result;
}
