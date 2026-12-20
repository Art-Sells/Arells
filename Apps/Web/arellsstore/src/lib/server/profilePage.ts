import { createHash } from 'node:crypto';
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
  /** Changes with anything drawn on the card, so link previews fetch the new image. */
  version: string;
};

export const SHARE_CARD_SIZE = { width: 1200, height: 630 } as const;
export const SHARE_CARD_TAGLINE = 'helps your investments never die';
// Bump with any change to the card's design; cached images are keyed by version.
const SHARE_CARD_REVISION = 4;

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

export function shareCard(
  { handle, name, avatarUrl }: Pick<PublicPortfolioAgent, 'handle' | 'name' | 'avatarUrl'>,
): ShareCard {
  const drawn = [SHARE_CARD_REVISION, name, avatarUrl ?? ''];
  const version = createHash('sha256').update(drawn.join('\n')).digest('hex').slice(0, 16);
  return { handle, name, avatarUrl, version };
}

/** Open Graph / Twitter image entry for the card. */
export function shareCardImage(card: ShareCard) {
  return {
    url: `/${card.handle}/share-card?v=${card.version}`,
    ...SHARE_CARD_SIZE,
    alt: `${card.name} ${SHARE_CARD_TAGLINE}`,
  };
}
