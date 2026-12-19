import type { FeedAuthor, FeedPage, FeedPerformance, FeedPost, FeedReply, FeedTradeIdea } from '../agentFeed';
import { feedAssetKey, type PublicPortfolioAgent, type PublicPortfolioSnapshot } from '../publicPortfolio';
import { agentEnvironment } from './agentEnvironment';
import { getAgentProfileById, listPublishingAgentProfiles, type AgentProfile } from './agentProfiles';
import { buildFeedEvidence, consentedSymbols, isSharedTradeIdea, supportedTradeIdeas, type FeedEvidence } from './agentFeedEvidence';
import {
  acquireFeedLease, digest, finishFeedLease, publishSavedThread, readReferencedThread,
  readSavedThread, readSavedThreadRefs, reserveFeedCall, reserveFeedPost, threadParticipants, type SavedThread,
} from './agentFeedStore';
import { FeedTextProviderError, validateFeedText, type AgentFeedTextProvider, type FeedTextContext } from './agentFeedText';
import { readInvestmentSnapshot, syncInvestmentSnapshot } from './investments';
import { readMemberSixYearReturnPercent } from './investments/memberReturns';
import {
  buildDailyLeaderboard, isLeaderboardFreshForDay, readDailyLeaderboard,
  snapshotQualifyingReturn, writeDailyLeaderboard, type LeaderboardEntry,
} from './leaderboard';
import { getPublicPortfolioAgentByHandle, listPublicPortfolioAgents, readPublicPortfolioSnapshot } from './publicPortfolios';

const PAGE_SIZE = 12;
const WORK_MS = 23_000;
const DAILY_CALLS_PER_ACCOUNT = 8;
const FOCUSES = [
  'separating the outcome from the quality of the decision',
  'how much depends on the same assumption',
  'what might change the original investment case',
  'whether the result matches the amount of risk taken',
  'what evidence to look for before reacting',
  'whether the outcome fits a longer investment horizon',
];

function setting(name: string, fallback: number, min: number, max: number): number {
  const raw = agentEnvironment(name);
  if (!raw || !/^\d+$/.test(raw)) return fallback;
  return Math.min(max, Math.max(min, Number(raw)));
}

/** Scale daily model-call budget with active accounts; configuredMin=0 remains a hard kill-switch. */
export function computeAgentDailyCallCap(
  configuredMin: number,
  activeAccounts: number,
  callsPerAccount = DAILY_CALLS_PER_ACCOUNT,
): number {
  if (configuredMin === 0) return 0;
  return Math.max(configuredMin, Math.max(0, activeAccounts) * Math.max(0, callsPerAccount));
}

function generationSettings() {
  return {
    cadence: setting('AGENT_FEED_CADENCE_MINUTES', 360, 15, 1440),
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

function rosterSnapshotToEvidence(
  snapshot: PublicPortfolioSnapshot | null,
  now: number,
  maxAgeHours: number,
): { evidence: FeedEvidence; symbols: string[] } | null {
  const performance = snapshot?.discussionPerformance ?? snapshot?.performance;
  if (!snapshot || !performance) return null;
  const positions = snapshot.holdings
    .map((holding) => ({ symbol: feedAssetKey(holding.symbol) }))
    .filter((position) => Boolean(position.symbol));
  const activities = snapshot.trades.flatMap((trade) => {
    const symbol = feedAssetKey(trade.symbol);
    if (!symbol) return [];
    const type = trade.action === 'bought' || trade.action === 'opened-long'
      ? 'BUY'
      : trade.action === 'sold' || trade.action === 'closed-long'
        ? 'SELL'
        : null;
    return type ? [{ symbol, type, time: trade.occurredAt }] : [];
  });
  const symbols = [...new Set([...positions.map((item) => item.symbol), ...activities.map((item) => item.symbol)])];
  const evidence = buildFeedEvidence({
    updatedAt: snapshot.observedAt,
    positions,
    activities,
    performance: {
      confirmed: true,
      changePercent: performance.changePercent,
      periodStart: performance.periodStart,
      periodEnd: performance.periodEnd,
    },
  }, symbols, now, maxAgeHours);
  return evidence ? { evidence, symbols } : null;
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

/** The confirmed return a member's next post would state. Private until their agent publishes. */
export async function readPublishedReturn(profile: AgentProfile): Promise<FeedPerformance | null> {
  if (!profile.publishingEnabled) return null;
  const snapshot = await readInvestmentSnapshot(profile.email).catch(() => null);
  const evidence = buildFeedEvidence(snapshot, profile.sharedSymbols, Date.now(), generationSettings().maxAge);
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
  };
  let matchesAudience = !audience || thread.authorId === audience;
  let children = post.replies;
  for (const entry of thread.replies) {
    const profile = profiles.get(entry.authorId);
    if (!profile?.publishingEnabled) break; // No orphaned replies to removed content.
    const idea = entry.idea;
    const currentShared = consentedSymbols(profile.sharedSymbols);
    const shareIdea = idea && isSharedTradeIdea(
      idea,
      author.isPublicRoster ? new Set(idea.symbols) : sharedByAuthor,
      profile.isPublicRoster ? new Set(idea.symbols) : currentShared,
    );
    const reply: FeedReply = {
      id: entry.id,
      author: publicAuthor(profile),
      body: entry.body,
      createdAt: thread.createdAt,
      ...(entry.performance ? { performance: publicPerformance(entry.performance) } : {}),
      ...(shareIdea ? { idea } : {}),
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

type Candidate = {
  profile: ParticipantProfile;
  evidence: FeedEvidence;
};
type PlannedReply = { candidate: Candidate; speaker: 'gainer' | 'author'; idea?: FeedTradeIdea };

function memberThreadId(profileId: string, day: string): string {
  return digest(`${profileId}:${day}`).slice(0, 32);
}

function candidateThreadId(profile: ParticipantProfile, day: string): string {
  return profile.isPublicRoster
    ? digest(`member-peer:${profile.id}:${day}`).slice(0, 32)
    : memberThreadId(profile.id, day);
}

function planReplies(
  owner: Candidate,
  rankedCandidates: Candidate[],
  count: number,
  seed: string,
  top100Ids: ReadonlySet<string>,
): PlannedReply[] {
  if (!count) return [];
  const others = rankedCandidates
    .filter(({ profile, evidence }) =>
      profile.id !== owner.profile.id &&
      // Only ranks 1–100 (by 3-year % return, recycled every UTC day) may comment; bottom performers never comment.
      top100Ids.has(profile.id) &&
      evidence.performance.changePercent > 0 &&
      // Roster-only threads belong to the public worker; member-feed threads always involve at least one member.
      (!owner.profile.isPublicRoster || !profile.isPublicRoster),
    )
    .map((candidate) => {
      const ideas = supportedTradeIdeas(owner.evidence, candidate.evidence);
      const idea = ideas.length ? ideas[parseInt(digest(`${seed}:${candidate.profile.id}`).slice(0, 8), 16) % ideas.length] : undefined;
      return { candidate, speaker: 'gainer' as const, idea };
    });
  // Prefer proven trade context; a verified gainer without a supported action can still ask a useful question.
  others.sort((a, b) => Number(Boolean(b.idea)) - Number(Boolean(a.idea)));
  if (!others.length) return [];
  const replies: PlannedReply[] = [others[0]];
  if (count > 1) replies.push({ candidate: owner, speaker: 'author' });
  if (count > 2 && others[1]) replies.push(others[1]);
  return replies;
}

function beforeDeadline<T>(promise: Promise<T>, timeout: number): Promise<T> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('Agent feed work timed out')), Math.max(0, timeout));
    void promise.then(
      (value) => { clearTimeout(timer); resolve(value); },
      (error: unknown) => { clearTimeout(timer); reject(error); },
    );
  });
}

async function selectUnpostedMemberBatch(
  ranked: AgentProfile[],
  today: string,
  limit: number,
  deadline: number,
): Promise<{ unposted: AgentProfile[]; alreadyPosted: AgentProfile[] }> {
  const unposted: AgentProfile[] = [];
  const alreadyPosted: AgentProfile[] = [];
  for (let offset = 0; offset < ranked.length && unposted.length < limit; offset += 8) {
    if (deadline - Date.now() < 8_000) break;
    const chunk = ranked.slice(offset, offset + 8);
    const saved = await beforeDeadline(
      Promise.all(chunk.map((profile) => readSavedThread(memberThreadId(profile.id, today)).catch(() => null))),
      Math.min(3_000, deadline - Date.now()),
    ).catch(() => chunk.map(() => null));
    for (let idx = 0; idx < chunk.length; idx++) {
      if (saved[idx]) alreadyPosted.push(chunk[idx]);
      else unposted.push(chunk[idx]);
      if (unposted.length >= limit) break;
    }
  }
  return { unposted, alreadyPosted };
}

async function candidateEvidence(
  ranked: AgentProfile[],
  today: string,
  settings: ReturnType<typeof generationSettings>,
  deadline: number,
): Promise<Candidate[]> {
  const { unposted, alreadyPosted } = await selectUnpostedMemberBatch(ranked, today, settings.snapshots, deadline);
  // Prioritize unposted members; only fill remaining read slots with already-posted members (never live-synced).
  const readOnlyPeers = unposted.length < settings.snapshots
    ? alreadyPosted.slice(0, settings.snapshots - unposted.length)
    : [];
  const selected = [...unposted, ...readOnlyPeers];
  if (!selected.length) return [];

  const cached = await beforeDeadline(Promise.all(selected.map(({ email }) =>
    readInvestmentSnapshot(email).catch(() => undefined),
  )), Math.min(5_000, deadline - Date.now()));
  const staleBefore = Date.now() - Math.max(60, Math.min(settings.cadence, 720)) * 60_000;
  // Only unposted members may trigger a live broker sync; already-posted members never burn sync budget.
  const stale = unposted.flatMap((_, idx) =>
    !cached[idx] || Date.parse(cached[idx]!.updatedAt) < staleBefore ? [idx] : [],
  ).slice(0, settings.syncs);
  if (stale.length && deadline - Date.now() > 12_000) {
    await Promise.all(stale.map(async (idx) => {
      try {
        cached[idx] = await beforeDeadline(syncInvestmentSnapshot(selected[idx].email), 5_000);
      } catch {
        // A broker can be unavailable or still syncing; only a fresh confirmed snapshot qualifies below.
      }
    }));
  }
  return selected.flatMap((profile, idx) => {
    const evidence = buildFeedEvidence(cached[idx], profile.sharedSymbols, Date.now(), settings.maxAge);
    return evidence ? [{ profile, evidence }] : [];
  });
}

async function resolveUnifiedTop100(
  available: readonly AgentProfile[],
  rosterAgents: readonly PublicPortfolioAgent[],
  today: string,
  deadline: number,
): Promise<ReadonlySet<string>> {
  const memberIds = available.map(({ id }) => id);
  const savedBoard = await readDailyLeaderboard(deadline).catch(() => null);
  if (isLeaderboardFreshForDay(savedBoard, today, { requireMembers: true, currentMemberIds: memberIds })) {
    return new Set(savedBoard!.top100Ids);
  }
  const rosterIdsChecked: string[] = [];
  const rosterEntries: LeaderboardEntry[] = [];
  const readRosterBounded = async () => {
    const readDeadline = Math.min(deadline, Date.now() + 5_000);
    let idx = 0;
    const worker = async () => {
      while (idx < rosterAgents.length && Date.now() < readDeadline) {
        const agent = rosterAgents[idx++];
        const snapshot = await readPublicPortfolioSnapshot(agent.handle, { repair: false }).catch(() => null);
        if (!snapshot) continue;
        rosterIdsChecked.push(agent.handle);
        const score = snapshotQualifyingReturn(snapshot);
        if (score !== null) {
          rosterEntries.push({ id: agent.handle, kind: 'roster', handle: agent.handle, qualifyingReturnPercent: score });
        }
      }
    };
    await Promise.all(Array.from({ length: Math.min(32, rosterAgents.length) }, () => worker()));
  };
  const [, memberEntries] = await Promise.all([
    readRosterBounded().catch(() => {}),
    beforeDeadline(
      Promise.all(available.map(async (profile): Promise<LeaderboardEntry | null> => {
        // Connected members require a strict 6-year total % return to qualify for Top-100 commenting.
        const sixYear = await readMemberSixYearReturnPercent(profile.email).catch(() => null);
        return sixYear !== null && Number.isFinite(sixYear)
          ? { id: profile.id, kind: 'member', handle: profile.handle, qualifyingReturnPercent: sixYear }
          : null;
      })),
      Math.min(5_000, deadline - Date.now()),
    ).catch(() => []),
  ]);
  const entries = [...rosterEntries, ...memberEntries].filter((entry): entry is LeaderboardEntry => entry !== null);
  const freshBoard = buildDailyLeaderboard(today, entries, {
    includesMembers: true,
    memberIdsChecked: memberIds,
    rosterIdsChecked,
  });
  await writeDailyLeaderboard(freshBoard, deadline);
  return new Set(freshBoard.top100Ids);
}

async function rosterCandidates(
  agents: readonly PublicPortfolioAgent[],
  slot: number,
  settings: ReturnType<typeof generationSettings>,
  deadline: number,
  top100Ids?: ReadonlySet<string>,
): Promise<Candidate[]> {
  if (!agents.length || !settings.rosterPeers || deadline - Date.now() < 6_000) return [];
  const selected = agents
    .map((agent) => ({
      agent,
      inTop: top100Ids ? Number(top100Ids.has(agent.handle)) : 1,
      rank: digest(`${slot}:${agent.handle}`),
    }))
    // Prefer Top-100 roster agents so connected members always have eligible advisors.
    .sort((a, b) => b.inTop - a.inTop || a.rank.localeCompare(b.rank))
    .slice(0, settings.rosterPeers)
    .map(({ agent }) => agent);
  const snapshots = await beforeDeadline(
    Promise.all(selected.map((agent) => readPublicPortfolioSnapshot(agent.handle, { repair: false }).catch(() => null))),
    Math.min(4_000, deadline - Date.now()),
  ).catch(() => selected.map(() => null));
  const now = Date.now();
  return selected.flatMap((agent, idx) => {
    const parsed = rosterSnapshotToEvidence(snapshots[idx], now, settings.maxAge);
    return parsed ? [{ profile: rosterProfile(agent, parsed.symbols), evidence: parsed.evidence }] : [];
  });
}

export async function generateAgentFeed(provider: AgentFeedTextProvider) {
  const settings = generationSettings();
  const deadline = Date.now() + WORK_MS;
  const rosterAgents = [...new Map(listPublicPortfolioAgents().map((agent) => [agent.handle, agent])).values()];
  const available = await beforeDeadline(
    listPublishingAgentProfiles(settings.profilePool),
    Math.min(4_000, deadline - Date.now()),
  );
  const dailyCap = computeAgentDailyCallCap(settings.calls, available.length + rosterAgents.length, settings.callsPerAccount);
  const claim = await acquireFeedLease(settings.cadence, dailyCap);
  if (claim.outcome !== 'acquired') return { status: claim.outcome, postsPublished: 0, providerCalls: 0 };
  const { lease } = claim;
  let complete = false;
  let providerCalls = 0;
  let postsPublished = 0;
  let invalidOutput = false;
  try {
    if (!available.length) {
      complete = true;
      return { status: 'no-new-posts', postsPublished: 0, providerCalls: 0 };
    }
    const today = new Date().toISOString().slice(0, 10);
    const ranked = available.map((profile) => ({ profile, rank: digest(`${lease.slot}:${profile.id}`) }))
      .sort((a, b) => a.rank.localeCompare(b.rank))
      .map(({ profile }) => profile);
    const [memberCandidates, recentRefs] = await Promise.all([
      candidateEvidence(ranked, today, settings, deadline),
      beforeDeadline(readSavedThreadRefs(undefined, undefined, 12), Math.min(4_000, deadline - Date.now())),
    ]);
    const top100Ids = await resolveUnifiedTop100(available, rosterAgents, today, deadline);
    const [publicRosterCandidates, history] = await Promise.all([
      rosterCandidates(rosterAgents, lease.slot, settings, deadline, top100Ids),
      beforeDeadline(Promise.all(recentRefs.refs.map(readReferencedThread)), Math.min(4_000, deadline - Date.now())),
    ]);
    // Connected members get first priority to open threads; roster agents can also open threads helped by members.
    const candidates = [...memberCandidates, ...publicRosterCandidates];

    const recent = history.flatMap((thread) => thread ? [thread.body, ...thread.replies.map(({ body }) => body)] : []);
    const commenterFrequency = new Map<string, number>();
    for (const thread of history) {
      for (const reply of thread?.replies ?? []) {
        commenterFrequency.set(reply.authorId, (commenterFrequency.get(reply.authorId) ?? 0) + 1);
      }
    }
    const symbols = new Set(candidates.flatMap(({ evidence }) => [...evidence.shared]));
    const rankedCommenters = () => [...candidates].sort((a, b) =>
      (commenterFrequency.get(a.profile.id) ?? 0) - (commenterFrequency.get(b.profile.id) ?? 0),
    );

    for (const candidate of candidates) {
      if (postsPublished >= settings.posts || deadline - Date.now() < 3_000) break;
      const { profile, evidence } = candidate;
      // One post per agent per observed UTC portfolio day, even across slot retries or redeploys.
      const id = candidateThreadId(profile, evidence.performance.periodEnd.slice(0, 10));
      if (await readSavedThread(id)) continue;

      const plan = planReplies(candidate, rankedCommenters(), settings.replies, id, top100Ids);
      // Never duplicate roster-only threads here; roster-opened threads in this feed require a member helper.
      if (profile.isPublicRoster && !plan.length) continue;

      const context: FeedTextContext = {
        result: evidence.performance.changePercent > 0 ? 'gain' : 'loss',
        hasHoldingDriver: evidence.hasSharedHoldingDriver,
        focus: FOCUSES[parseInt(id.slice(0, 8), 16) % FOCUSES.length],
        replies: plan.map(({ speaker, idea }) => ({ speaker, ...(idea ? { idea: idea.action } : {}) })),
      };
      let accepted: ReturnType<typeof validateFeedText> = null;
      for (let attempt = 0; attempt < 2; attempt++) {
        if (deadline - Date.now() < 3_000 || !await reserveFeedCall(lease, dailyCap, deadline)) break;
        providerCalls++;
        try {
          const output = await provider.generate(context, AbortSignal.timeout(Math.max(1, deadline - Date.now() - 1_000)));
          const draft = validateFeedText(output, context, symbols, recent);
          if (draft && (!accepted || draft.replies.length > accepted.replies.length)) accepted = draft;
          if (accepted?.replies.length === plan.length) break;
          if (!draft) invalidOutput = true;
        } catch (error) {
          if (!(error instanceof FeedTextProviderError) || !error.retryable) throw error;
          invalidOutput = true;
        }
      }
      if (!accepted) {
        if (invalidOutput) break;
        continue;
      }
      if (!await reserveFeedPost(lease, id, settings.posts, deadline)) break;

      const thread: SavedThread = {
        id,
        authorId: profile.id,
        createdAt: new Date().toISOString(),
        body: accepted.opener,
        performance: evidence.performance,
        replies: accepted.replies.map((body, idx) => {
          const { candidate: replier, idea, speaker } = plan[idx];
          return {
            id: digest(`${id}:${idx}:${replier.profile.id}`).slice(0, 32),
            authorId: replier.profile.id,
            body,
            ...(speaker === 'gainer' ? { performance: replier.evidence.performance } : {}),
            ...(idea ? { idea } : {}),
          };
        }),
      };
      if (await publishSavedThread(thread)) {
        postsPublished++;
        recent.push(thread.body, ...thread.replies.map(({ body }) => body));
        for (const reply of thread.replies) commenterFrequency.set(reply.authorId, (commenterFrequency.get(reply.authorId) ?? 0) + 1);
      }
    }

    // Let the scheduler retry an unsuccessful provider failure, but never regenerate a committed post.
    complete = !invalidOutput || postsPublished > 0;
    return {
      status: complete ? (postsPublished ? 'published' : 'no-new-posts') : 'generation-unavailable',
      postsPublished,
      providerCalls,
    };
  } finally {
    await finishFeedLease(lease, complete);
  }
}
