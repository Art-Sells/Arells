import { createHash } from 'node:crypto';
import { feedPercentMagnitude } from '../feedReturn';
import { periodPercent } from '../profileReturns';
import {
  PORTFOLIO_RANGES, type PortfolioRange, type PublicPortfolioAgent, type PublicPortfolioSnapshot,
} from '../publicPortfolio';
import { readPublishedReturn } from './agentConversations';
import { getAgentProfileByHandle, type AgentProfile } from './agentProfiles';
import { getPublicPortfolioAgentByHandle, readPublicPortfolioSnapshot } from './publicPortfolios';

export type FoundAgentProfile =
  | { kind: 'managed'; profile: PublicPortfolioAgent }
  | { kind: 'user'; profile: AgentProfile };

export type ShareCard = {
  handle: string;
  name: string;
  avatarUrl: string | null;
  /** The profile header's 24hr Gained/Lost; null when there is no number to show. */
  result: { label: 'Gained:' | 'Lost:'; amount: string; direction: 'gain' | 'loss' | 'flat' } | null;
  /** Changes with anything drawn on the card, so link previews fetch the new image. */
  version: string;
};

type DayReaders = {
  snapshot: (handle: string) => Promise<PublicPortfolioSnapshot | null>;
  member: (profile: AgentProfile) => Promise<number | null>;
};

export const SHARE_CARD_SIZE = { width: 1200, height: 630 } as const;
// Bump with any change to the card's design; cached images are keyed by version.
const SHARE_CARD_REVISION = 3;

/** Public portfolio handles can't belong to a member, so they resolve first. */
export async function findAgentProfile(handle: string): Promise<FoundAgentProfile | null> {
  const managed = getPublicPortfolioAgentByHandle(handle.toLowerCase());
  if (managed) return { kind: 'managed', profile: managed };
  const profile = await getAgentProfileByHandle(handle);
  return profile ? { kind: 'user', profile } : null;
}

/** Profiles show the last saved observation, however old. */
export function readProfileSnapshot(handle: string): Promise<PublicPortfolioSnapshot | null> {
  return readPublicPortfolioSnapshot(handle, { maxAgeMs: Infinity }).catch(() => null);
}

/** A member's balances stay private; their day percent shows once their agent publishes it. */
export async function readMemberDayChange(profile: AgentProfile): Promise<number | null> {
  const published = await readPublishedReturn(profile).catch(() => null);
  return published?.changePercent ?? null;
}

/** Only the 24hr period has a member percent; the others stay empty. */
export function memberReturns(change: number | null): Record<PortfolioRange, number | null> | undefined {
  if (change == null) return undefined;
  return Object.fromEntries(PORTFOLIO_RANGES.map((range) => [range, range === '24hr' ? change : null])) as
    Record<PortfolioRange, number | null>;
}

function dayChange(snapshot: PublicPortfolioSnapshot | null) {
  if (!snapshot) return null;
  return periodPercent('24hr', snapshot.pnlPercent, snapshot.pnlUsd, snapshot.performance, snapshot.pnlEquity);
}

function dayResult(change: number): NonNullable<ShareCard['result']> {
  return {
    label: change < 0 ? 'Lost:' : 'Gained:',
    amount: `${change > 0 ? '+' : change < 0 ? '−' : ''}${feedPercentMagnitude(change)}`,
    direction: change > 0 ? 'gain' : change < 0 ? 'loss' : 'flat',
  };
}

export function shareCard(
  { handle, name, avatarUrl }: Pick<PublicPortfolioAgent, 'handle' | 'name' | 'avatarUrl'>,
  change: number | null,
): ShareCard {
  const result = change != null && Number.isFinite(change) ? dayResult(change) : null;
  const drawn = [SHARE_CARD_REVISION, name, avatarUrl ?? '', result ? `${result.label} ${result.amount}` : ''];
  const version = createHash('sha256').update(drawn.join('\n')).digest('hex').slice(0, 16);
  return { handle, name, avatarUrl, result, version };
}

export async function readShareCard(
  found: FoundAgentProfile,
  read: DayReaders = { snapshot: readProfileSnapshot, member: readMemberDayChange },
): Promise<ShareCard> {
  const change = found.kind === 'managed'
    ? dayChange(await read.snapshot(found.profile.handle))
    : await read.member(found.profile);
  return shareCard(found.profile, change);
}

/** Open Graph / Twitter image entry for the card. */
export function shareCardImage(card: ShareCard) {
  return {
    url: `/${card.handle}/share-card?v=${card.version}`,
    ...SHARE_CARD_SIZE,
    alt: card.result ? `${card.name}. ${card.result.label} ${card.result.amount}` : card.name,
  };
}
