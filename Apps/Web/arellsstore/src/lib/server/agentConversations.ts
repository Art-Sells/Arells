import type { FeedAuthor, FeedPage, FeedPerformance, FeedPost, FeedReply, FeedTradeIdea } from '../agentFeed';
import { agentEnvironment } from './agentEnvironment';
import { getAgentProfileById, listPublishingAgentProfiles, type AgentProfile } from './agentProfiles';
import { buildFeedEvidence, consentedSymbols, isSharedTradeIdea, supportedTradeIdeas, type FeedEvidence } from './agentFeedEvidence';
import {
  acquireFeedLease, digest, finishFeedLease, publishSavedThread, readReferencedThread,
  readSavedThread, readSavedThreadRefs, reserveFeedCall, reserveFeedPost, threadParticipants, type SavedThread,
} from './agentFeedStore';
import { FeedTextProviderError, validateFeedText, type AgentFeedTextProvider, type FeedTextContext } from './agentFeedText';
import { readInvestmentSnapshot, syncInvestmentSnapshot } from './investments';

const PAGE_SIZE = 12;
const WORK_MS = 23_000;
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

function generationSettings() {
  return {
    cadence: setting('AGENT_FEED_CADENCE_MINUTES', 360, 15, 1440),
    calls: setting('AGENT_FEED_MAX_DAILY_CALLS', 8, 0, 100),
    posts: setting('AGENT_FEED_POSTS_PER_RUN', 2, 1, 4),
    replies: setting('AGENT_FEED_MAX_REPLIES', 2, 0, 3),
    profilePool: setting('AGENT_FEED_PROFILE_POOL', 100, 4, 250),
    snapshots: setting('AGENT_FEED_SNAPSHOTS_PER_RUN', 16, 2, 32),
    syncs: setting('AGENT_FEED_SNAPSHOT_SYNCS_PER_RUN', 2, 0, 4),
    maxAge: setting('AGENT_FEED_SNAPSHOT_MAX_AGE_HOURS', 72, 1, 168),
  };
}

function publicAuthor({ handle, name, avatarUrl }: AgentProfile): FeedAuthor {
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
  getProfile: (id: string) => Promise<AgentProfile | null>,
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
    const shareIdea = idea && isSharedTradeIdea(idea, sharedByAuthor, currentShared);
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
  const profiles = new Map<string, Promise<AgentProfile | null>>();
  function getProfile(id: string) {
    let profile = profiles.get(id);
    if (!profile) {
      profile = getAgentProfileById(id);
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
  profile: AgentProfile;
  evidence: FeedEvidence;
};
type PlannedReply = { candidate: Candidate; speaker: 'gainer' | 'author'; idea?: FeedTradeIdea };

function planReplies(owner: Candidate, rankedCandidates: Candidate[], count: number, seed: string): PlannedReply[] {
  if (!count) return [];
  const others = rankedCandidates
    .filter(({ profile, evidence }) => profile.id !== owner.profile.id && evidence.performance.changePercent > 0)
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

async function candidateEvidence(
  ranked: AgentProfile[],
  settings: ReturnType<typeof generationSettings>,
  deadline: number,
): Promise<Candidate[]> {
  const selected = ranked.slice(0, settings.snapshots);
  const cached = await beforeDeadline(Promise.all(selected.map(({ email }) =>
    readInvestmentSnapshot(email).catch(() => undefined),
  )), Math.min(5_000, deadline - Date.now()));
  const staleBefore = Date.now() - Math.max(60, Math.min(settings.cadence, 720)) * 60_000;
  const stale = cached.flatMap((snapshot, idx) =>
    !snapshot || Date.parse(snapshot.updatedAt) < staleBefore ? [idx] : [],
  ).slice(0, settings.syncs);
  if (deadline - Date.now() > 12_000) {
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

export async function generateAgentFeed(provider: AgentFeedTextProvider) {
  const settings = generationSettings();
  const deadline = Date.now() + WORK_MS;
  const claim = await acquireFeedLease(settings.cadence, settings.calls);
  if (claim.outcome !== 'acquired') return { status: claim.outcome, postsPublished: 0, providerCalls: 0 };
  const { lease } = claim;
  let complete = false;
  let providerCalls = 0;
  let postsPublished = 0;
  let invalidOutput = false;
  try {
    const [available, recentRefs] = await beforeDeadline(Promise.all([
      listPublishingAgentProfiles(settings.profilePool),
      readSavedThreadRefs(undefined, undefined, 12),
    ]), Math.min(6_000, deadline - Date.now()));
    const ranked = available.map((profile) => ({ profile, rank: digest(`${lease.slot}:${profile.id}`) }))
      .sort((a, b) => a.rank.localeCompare(b.rank))
      .map(({ profile }) => profile);
    const [candidates, history] = await Promise.all([
      candidateEvidence(ranked, settings, deadline),
      beforeDeadline(Promise.all(recentRefs.refs.map(readReferencedThread)), 5_000),
    ]);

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
      const id = digest(`${profile.id}:${evidence.performance.periodEnd.slice(0, 10)}`).slice(0, 32);
      if (await readSavedThread(id)) continue;

      const plan = planReplies(candidate, rankedCommenters(), settings.replies, id);
      const context: FeedTextContext = {
        result: evidence.performance.changePercent > 0 ? 'gain' : 'loss',
        hasHoldingDriver: evidence.hasSharedHoldingDriver,
        focus: FOCUSES[parseInt(id.slice(0, 8), 16) % FOCUSES.length],
        replies: plan.map(({ speaker, idea }) => ({ speaker, ...(idea ? { idea: idea.action } : {}) })),
      };
      let accepted: ReturnType<typeof validateFeedText> = null;
      for (let attempt = 0; attempt < 2; attempt++) {
        if (deadline - Date.now() < 3_000 || !await reserveFeedCall(lease, settings.calls, deadline)) break;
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
