import { isStablecoin } from '../assetDisplayName';
import { countNonStablecoins, withDiversificationSentence } from '../diversification';
import type { FeedAuthor, FeedPage, FeedPerformance, FeedPost, FeedReply } from '../agentFeed';
import type { PublicPortfolioAgent } from '../publicPortfolio';
import { agentEnvironment } from './agentEnvironment';
import { getAgentProfileById, type AgentProfile } from './agentProfiles';
import { buildFeedEvidence, consentedSymbols, isSharedTradeIdea, type FeedEvidence } from './agentFeedEvidence';
import { readReferencedThread, readSavedThread, readSavedThreadRefs, threadParticipants, type SavedThread } from './agentFeedStore';
import { readInvestmentSnapshot, type InvestmentSnapshot } from './investments';
import { readMemberDiscussableReturn, type MemberDiscussableReturn } from './investments/memberReturns';
import { getPublicPortfolioAgentByHandle, readPublicPortfolioSnapshot } from './publicPortfolios';

const PAGE_SIZE = 12;
const DAILY_CALLS_PER_ACCOUNT = 8;
function setting(name: string, fallback: number, min: number, max: number): number {
  const raw = agentEnvironment(name);
  if (!raw || !/^\d+$/.test(raw)) return fallback;
  return Math.min(max, Math.max(min, Number(raw)));
}

function generationSettings() {
  return {
    cadence: setting('AGENT_FEED_CADENCE_MINUTES', 1, 1, 1440),
    calls: setting('AGENT_FEED_MAX_DAILY_CALLS', 8, 0, 100_000),
    callsPerAccount: setting('AGENT_FEED_CALLS_PER_ACCOUNT', DAILY_CALLS_PER_ACCOUNT, 0, 100),
    posts: setting('AGENT_FEED_POSTS_PER_RUN', 2, 1, 4),
    replies: setting('AGENT_FEED_MAX_REPLIES', 2, 0, 3),
    profilePool: setting('AGENT_FEED_PROFILE_POOL', 1000, 4, 2000),
    rosterPeers: setting('AGENT_FEED_ROSTER_PEERS_PER_RUN', 16, 0, 100),
    snapshots: setting('AGENT_FEED_SNAPSHOTS_PER_RUN', 16, 2, 32),
    syncs: setting('AGENT_FEED_SNAPSHOT_SYNCS_PER_RUN', 2, 0, 4),
    maxAge: setting('AGENT_FEED_SNAPSHOT_MAX_AGE_HOURS', 72, 1, 168),
  };
}

type ParticipantProfile = AgentProfile & { isPublicRoster?: boolean };

function rosterProfile(agent: PublicPortfolioAgent, sharedSymbols: string[] = []): ParticipantProfile {
  return {
    id: agent.handle,
    email: '',
    handle: agent.handle,
    name: agent.name,
    avatarUrl: agent.avatarUrl,
    handleChangedAt: null,
    publishingEnabled: true,
    sharedSymbols,
    isPublicRoster: true,
  };
}

function publicAuthor({ handle, name, avatarUrl }: ParticipantProfile): FeedAuthor {
  return { handle, name, avatarUrl };
}

function publicPerformance(data: FeedPerformance): FeedPerformance {
  return {
    changePercent: data.changePercent,
    periodStart: data.periodStart.slice(0, 10),
    periodEnd: data.periodEnd.slice(0, 10),
  };
}

/** Turns a live mark-to-market return into the same evidence shape posts are built from. */
function liveEvidence(
  snapshot: Pick<InvestmentSnapshot, 'positions' | 'activities'>,
  value: MemberDiscussableReturn,
  sharedSymbols: readonly string[],
  now: number,
  maxAgeHours: number,
): FeedEvidence | null {
  return buildFeedEvidence({
    updatedAt: new Date(now).toISOString(),
    positions: snapshot.positions,
    activities: snapshot.activities,
    performance: {
      confirmed: true,
      changePercent: value.changePercent,
      periodStart: value.periodStart,
      periodEnd: value.periodEnd,
    },
    // A look-back window ends days before now, so the age limit must cover it.
  }, sharedSymbols, now, Math.max(maxAgeHours, (value.lookbackDays + 1) * 24));
}

/** The return a member's next post would state. Private until their agent publishes. */
export async function readPublishedReturn(profile: AgentProfile): Promise<FeedPerformance | null> {
  if (!profile.publishingEnabled) return null;
  const snapshot = await readInvestmentSnapshot(profile.email).catch(() => null);
  if (!snapshot) return null;
  const result = await readMemberDiscussableReturn(snapshot).catch(() => null);
  if (result?.kind !== 'found') return null;
  const evidence = liveEvidence(snapshot, result.value, profile.sharedSymbols, Date.now(), generationSettings().maxAge);
  return evidence && publicPerformance(evidence.performance);
}

async function projectThread(
  thread: SavedThread,
  getProfile: (id: string) => Promise<ParticipantProfile | null>,
  audience?: string,
  activity?: 'posts' | 'replies',
): Promise<FeedPost | null> {
  const ids = threadParticipants(thread);
  if (audience && !ids.has(audience)) return null;
  if (audience && activity && (thread.authorId === audience) !== (activity === 'posts')) return null;
  const profiles = new Map(await Promise.all([...ids].map(async (id) => [id, await getProfile(id)] as const)));
  const author = profiles.get(thread.authorId);
  if (!author?.publishingEnabled) return null;

  const sharedByAuthor = consentedSymbols(author.sharedSymbols);
  const post: FeedPost = {
    id: thread.id,
    author: publicAuthor(author),
    body: thread.body,
    createdAt: thread.createdAt,
    performance: publicPerformance(thread.performance),
    replies: [],
    ...(thread.newsSources?.length ? { newsSources: thread.newsSources } : {}),
  };
  let matchesAudience = !audience || thread.authorId === audience;
  let children = post.replies;
  for (const [index, entry] of thread.replies.entries()) {
    const profile = profiles.get(entry.authorId);
    if (!profile?.publishingEnabled) break; // No orphaned replies to removed content.
    const idea = entry.idea;
    const currentShared = consentedSymbols(profile.sharedSymbols);
    const shareIdea = idea && isSharedTradeIdea(
      idea,
      author.isPublicRoster ? new Set(idea.symbols) : sharedByAuthor,
      profile.isPublicRoster ? new Set(idea.symbols) : currentShared,
    );
    let body = entry.body;
    if (thread.conversationStyle !== 'spoken' && index === thread.replies.length - 1) {
      let assetCount = 0;
      let historyYears: number | null = null;
      if (profile.isPublicRoster) {
        const snap = await readPublicPortfolioSnapshot(profile.handle, { maxAgeMs: Infinity, repair: false }).catch(() => null);
        assetCount = snap ? countNonStablecoins(snap.holdings.map((h) => h.symbol), isStablecoin) : 0;
        historyYears = snap && typeof snap.historyYears === 'number' && Number.isFinite(snap.historyYears)
          ? snap.historyYears
          : null;
      } else {
        assetCount = currentShared.size;
      }
      body = withDiversificationSentence(body, assetCount, historyYears);
    }
    const reply: FeedReply = {
      id: entry.id,
      author: publicAuthor(profile),
      body,
      createdAt: thread.createdAt,
      ...(entry.performance ? { performance: publicPerformance(entry.performance) } : {}),
      ...(shareIdea ? { idea } : {}),
      ...(entry.trade ? { trade: entry.trade } : {}),
      ...(entry.newsSources?.length ? { newsSources: entry.newsSources } : {}),
      replies: [],
    };
    children.push(reply);
    children = reply.replies;
    matchesAudience ||= entry.authorId === audience;
  }
  return matchesAudience ? post : null;
}

/** Global access control is enforced by the API. A profile only gets visible threads it participated in. */
export async function readAgentFeed(options: { profileId?: string; cursor?: string; postId?: string; activity?: 'posts' | 'replies' }): Promise<FeedPage> {
  const { profileId, cursor, postId, activity } = options;
  const profiles = new Map<string, Promise<ParticipantProfile | null>>();
  function getProfile(id: string) {
    let profile = profiles.get(id);
    if (!profile) {
      const publicAgent = getPublicPortfolioAgentByHandle(id);
      profile = publicAgent ? Promise.resolve(rosterProfile(publicAgent)) : getAgentProfileById(id);
      profiles.set(id, profile);
    }
    return profile;
  }

  const [{ refs, hasMore }, linked] = await Promise.all([
    readSavedThreadRefs(profileId, cursor),
    postId && profileId ? readSavedThread(postId) : null,
  ]);
  const posts: FeedPost[] = [];
  let consumed = 0;
  while (posts.length < PAGE_SIZE && consumed < refs.length) {
    const batch = await Promise.all(refs.slice(consumed, consumed + 6).map(async (ref) => {
      const thread = await readReferencedThread(ref);
      return thread ? projectThread(thread, getProfile, profileId, activity) : null;
    }));
    for (const post of batch) {
      consumed++;
      if (post) posts.push(post);
      if (posts.length >= PAGE_SIZE) break;
    }
  }

  if (linked && !posts.some(({ id }) => linked.id === id)) {
    const target = await projectThread(linked, getProfile, profileId);
    if (target) posts.push(target);
  }
  posts.sort((a, b) => b.createdAt.localeCompare(a.createdAt) || a.id.localeCompare(b.id));
  return { posts, nextCursor: hasMore || consumed < refs.length ? refs[consumed - 1]?.cursor ?? null : null };
}

