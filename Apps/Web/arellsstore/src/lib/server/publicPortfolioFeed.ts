import { setTimeout as delay } from 'node:timers/promises';
import type { FeedAuthor, FeedPage, FeedPost, FeedReply } from '../agentFeed';
import { DISCUSSION_SAMPLE_TOLERANCE_MS, type PublicPortfolioAgent } from '../publicPortfolio';
import { publicTradeSuggestion } from '../publicTradeSuggestion';
import { agentEnvironment } from './agentEnvironment';
import { FeedTextProviderError, type AgentFeedTextProvider, type FeedTextContext } from './agentFeedText';
import { getPublicPortfolioAgentByHandle, listPublicPortfolioAgents, readPublicPortfolioSnapshot } from './publicPortfolios';
import {
  addPublicFeedSymbols, buildPublicFeedEvidence, copyPublicPerformance, copyPublicReplyTrade,
  isBarePublicPortfolioRecap, isFreshPublicEvidence, validatePublicFeedText, type PublicFeedEvidence,
} from './publicPortfolioFeedEvidence';
import {
  acquirePublicFeedLease, finishPublicFeedLease, publicFeedDigest, publishFirstPublicPeerReply, publishPublicSavedThread,
  readPublicReferencedThread, readPublicSavedThread, readPublicThreadRefs,
  reservePublicFeedCall, reservePublicFeedPost, reservePublicFeedReply, withinPublicFeedDeadline, PublicFeedTimeout, MAX_ATTEMPTS_PER_POST,
  type PublicFeedActivity, type SavedPublicReply, type SavedPublicThread,
} from './publicPortfolioFeedStore';

const PAGE_SIZE = 12;
const WORK_MS = 23_000;
const FINISH_MS = 2_000;
const READ_MS = 9_000;
const MAX_DAILY_PEER_REPLIES = 2;
const NEXT_STEPS = {
  gain: ['I can write down what would make me take some profit.', 'I can check my risk before adding to a position.'],
  loss: ['I can review what would make me cut back on a position.', 'I can compare my original plan with the risk I took.'],
  flat: ['I can review what would make me change a position.', 'I can check my original reasons before buying more.'],
};

function setting(name: string, fallback: number, min: number, max: number) {
  const raw = agentEnvironment(`PUBLIC_PORTFOLIO_FEED_${name}`);
  return raw && /^\d+$/.test(raw) ? Math.min(max, Math.max(min, Number(raw))) : fallback;
}

function settings() {
  return {
    cadence: setting('CADENCE_MINUTES', 5, 1, 1440),
    calls: setting('MAX_DAILY_CALLS', 40, 0, 100),
    posts: setting('POSTS_PER_RUN', 4, 1, 4),
    spacingMs: setting('POST_SPACING_SECONDS', 30, 0, 30) * 1000,
    replies: setting('MAX_REPLIES', 2, 0, 3),
    snapshots: setting('SNAPSHOTS_PER_RUN', 20, 2, 32),
    maxAge: setting('MAX_AGE_HOURS', 24, 1, 48),
  };
}

type FeedOptions = { handle?: string; postId?: string; cursor?: string; activity?: PublicFeedActivity };

function author({ handle, name, avatarUrl }: PublicPortfolioAgent): FeedAuthor {
  return { handle, name, avatarUrl };
}

function project(thread: SavedPublicThread, handle?: string, activity?: PublicFeedActivity): FeedPost | null {
  const owner = getPublicPortfolioAgentByHandle(thread.handle);
  if (!owner || (handle && activity === 'posts' && owner.handle !== handle) ||
    (handle && activity === 'replies' && owner.handle === handle)) return null;
  const post: FeedPost = {
    id: thread.id, author: author(owner), createdAt: thread.createdAt, body: thread.body,
    performance: copyPublicPerformance(thread.performance), replies: [],
  };
  let replies = post.replies;
  let related = !handle || owner.handle === handle;
  for (const entry of thread.replies) {
    const speaker = getPublicPortfolioAgentByHandle(entry.handle);
    if (!speaker) break; // No orphaned child replies.
    const trade = entry.trade && copyPublicReplyTrade(entry.trade);
    const reply: FeedReply = {
      id: entry.id, author: author(speaker), body: trade ? publicTradeSuggestion(trade) : entry.body, replies: [],
      ...(entry.performance ? { performance: copyPublicPerformance(entry.performance) } : {}),
      ...(trade ? { trade } : {}),
    };
    related ||= speaker.handle === handle;
    replies.push(reply);
    replies = reply.replies;
  }
  return related ? post : null;
}

/** Global public threads or activity for one allowlisted public profile, never private agent data. */
export async function readPublicPortfolioFeed(options: FeedOptions): Promise<FeedPage> {
  const profile = options.handle === undefined ? undefined : getPublicPortfolioAgentByHandle(options.handle);
  if (options.handle !== undefined && !profile) return { posts: [], nextCursor: null };
  const handle = profile?.handle;
  const deadline = Date.now() + READ_MS;
  const [{ refs, hasMore }, linked] = await Promise.all([
    readPublicThreadRefs({ handle, activity: options.activity, cursor: options.cursor }, deadline),
    handle && options.postId ? readPublicSavedThread(options.postId, deadline) : null,
  ]);
  const posts: FeedPost[] = [];
  let consumed = 0;
  while (posts.length < PAGE_SIZE && consumed < refs.length) {
    const batch = await Promise.all(refs.slice(consumed, consumed + 6).map(async (ref) => {
      const thread = await readPublicReferencedThread(ref, deadline);
      if (!thread) return null;
      // Keep portfolio-only updates on profiles, but do not show them as Home discussions.
      if (!handle && !thread.replies.length && isBarePublicPortfolioRecap(thread.body)) return null;
      return project(thread, handle, options.activity);
    }));
    for (const post of batch) {
      consumed++;
      if (post) posts.push(post);
      if (posts.length >= PAGE_SIZE) break;
    }
  }

  // An old thread can be opened regardless of which activity tab is selected.
  if (linked && !posts.some(({ id }) => id === linked.id)) {
    const anchored = project(linked, handle);
    if (anchored) posts.push(anchored);
  }
  posts.sort((a, b) => b.createdAt.localeCompare(a.createdAt) || a.id.localeCompare(b.id));
  return { posts, nextCursor: hasMore || consumed < refs.length ? refs[consumed - 1]?.cursor ?? null : null };
}

type PlannedReply = { speaker: 'gainer' | 'author'; evidence: PublicFeedEvidence };

function planReplies(owner: PublicFeedEvidence, candidates: PublicFeedEvidence[], count: number): PlannedReply[] {
  if (!count) return [];
  const others = candidates.filter((candidate) =>
    candidate.agent.handle !== owner.agent.handle &&
    candidate.cohort === owner.cohort &&
    candidate.performance.changePercent > 0 && candidate.trade,
  );
  if (!others.length) return [];
  const plan: PlannedReply[] = [{ speaker: 'gainer', evidence: others[0] }];
  if (count > 1) plan.push({ speaker: 'author', evidence: owner });
  if (count > 2 && others[1]) plan.push({ speaker: 'gainer', evidence: others[1] });
  return plan;
}

function threadId(handle: string, period: string) {
  return publicFeedDigest(`public:${handle}:${period}`).slice(0, 32);
}

function dailyId({ agent, cohort, periodEnd }: PublicFeedEvidence) {
  const day = cohort.includes(':') ? new Date(periodEnd - 1).toISOString().slice(0, 10) : cohort;
  return threadId(agent.handle, day);
}

function contextFor(owner: PublicFeedEvidence, plan: PlannedReply[], id: string): FeedTextContext {
  const change = owner.performance.changePercent;
  const result = change > 0 ? 'gain' : change < 0 ? 'loss' : 'flat';
  const steps = NEXT_STEPS[result];
  const step = steps[parseInt(id.slice(0, 8), 16) % steps.length];
  const firstTrade = plan.find(({ speaker }) => speaker === 'gainer')?.evidence.trade;
  const writtenSuggestion = firstTrade ? publicTradeSuggestion({ ...firstTrade, symbol: 'this asset' }) : '';
  return {
    result,
    hasHoldingDriver: false,
    focus: `Use plain words. Write two statements, no questions. Start with “My portfolio was ${result === 'gain' ? 'up' : result === 'loss' ? 'down' : 'unchanged'} overall.” Then give one concrete next step starting with “I can”, like “${step}”, without claiming that the agent already did it. ${writtenSuggestion ? `The reader will see the first peer's verified trade: “${writtenSuggestion}” For the peer's draft field, use a short practical sentence starting with “Check” or “Consider”; do not repeat the trade. For the author's reply, respond directly to the suggestion with “I can” and a concrete next step. Do not claim the author owns or traded the same asset. ` : ''}Do not use jargon, discuss unverified news, or infer what caused the portfolio result.`,
    replies: plan.map(({ speaker }) => ({ speaker })),
  };
}

function tradeReply(id: string, index: number, evidence: PublicFeedEvidence): SavedPublicReply | null {
  const { agent, performance, trade } = evidence;
  return trade ? {
    id: publicFeedDigest(`${id}:${index}:${agent.handle}`).slice(0, 32),
    handle: agent.handle, body: publicTradeSuggestion(trade), performance, trade,
    createdAt: new Date(Date.now()).toISOString(),
  } : null;
}

function isSameSavedWindow(thread: SavedPublicThread, owner: PublicFeedEvidence) {
  const start = Date.parse(thread.performance.periodStart);
  const end = Date.parse(thread.performance.periodEnd);
  if (owner.cohort.includes(':')) return start === owner.periodStart && end === owner.periodEnd;
  const day = Date.parse(owner.cohort);
  return Math.abs(start - day) <= DISCUSSION_SAMPLE_TOLERANCE_MS &&
    Math.abs(end - (day + 86_400_000)) <= DISCUSSION_SAMPLE_TOLERANCE_MS;
}

export async function generatePublicPortfolioFeed(
  provider: AgentFeedTextProvider,
  options: { intervalMs?: number; maxWorkMs?: number; singleUpdate?: boolean } = {},
) {
  const config = settings();
  const deadline = Date.now() + (options.maxWorkMs ?? WORK_MS);
  const workDeadline = deadline - FINISH_MS;
  const claim = await acquirePublicFeedLease(config.cadence, config.calls, workDeadline, {
    intervalMs: options.intervalMs, allowReplyOnly: config.replies > 0,
  });
  if (claim.outcome !== 'acquired') return { status: claim.outcome, postsPublished: 0, providerCalls: 0 };
  const { lease, commentCounts, claimedCommenters, authors, postAttempts } = claim;
  const updateCap = options.singleUpdate ? 1 : config.posts;
  let nextPublication = claim.lastPostAt + config.spacingMs;
  let completed = false;
  let providerCalls = 0;
  let postsPublished = 0;
  let repliesAdded = 0;
  let invalidOutput = false;
  try {
    const roster = [...new Map(listPublicPortfolioAgents().map((agent) => [agent.handle, agent])).values()];
    const ranked = roster.map((agent) => ({ agent, rank: publicFeedDigest(`${lease.slot}:${agent.handle}`) }))
      .sort((a, b) => a.rank.localeCompare(b.rank)).slice(0, config.snapshots);
    const symbols = new Set<string>();
    const snapshots = await Promise.all(ranked.map(async ({ agent }) => {
      try {
        return await withinPublicFeedDeadline(Math.min(workDeadline, Date.now() + 6_000), () =>
          readPublicPortfolioSnapshot(agent.handle));
      } catch {
        return null; // No substitute for an unavailable source.
      }
    }));
    const now = Date.now();
    const candidates = ranked.flatMap(({ agent }, index) => {
      const snapshot = snapshots[index];
      if (!snapshot) return [];
      addPublicFeedSymbols(snapshot, symbols);
      const evidence = buildPublicFeedEvidence(agent, snapshot, now, config.maxAge);
      return evidence ? [evidence] : [];
    });
    if (!candidates.length) return { status: 'no-new-posts', postsPublished, providerCalls };
    const observed = await Promise.all(candidates.map(async (owner) => {
      const id = dailyId(owner);
      const saved = await readPublicSavedThread(id, workDeadline) ??
        (owner.cohort.includes(':') ? await readPublicSavedThread(threadId(owner.agent.handle, owner.cohort), workDeadline) : null);
      return { owner, id, saved };
    }));
    const count = (handle: string) => commentCounts.get(handle) ?? 0;
    // Older same-day threads can contain real comments that predate durable quota tracking.
    const today = new Date(now).toISOString().slice(0, 10);
    for (const { saved } of observed) {
      if (!saved) continue;
      const tracked = claimedCommenters[saved.id] ?? [];
      const untracked = new Set(saved.replies
        .filter((entry) => entry.handle !== saved.handle && !tracked.includes(entry.handle) &&
          (entry.createdAt ?? saved.createdAt).slice(0, 10) === today)
        .map(({ handle }) => handle));
      for (const handle of untracked) commentCounts.set(handle, count(handle) + 1);
    }
    const peersFor = (id: string) => {
      const alreadyClaimed = (handle: string) => (claimedCommenters[id] ?? []).includes(handle);
      return candidates.filter((candidate) =>
        (alreadyClaimed(candidate.agent.handle) || count(candidate.agent.handle) < MAX_DAILY_PEER_REPLIES) &&
        isFreshPublicEvidence(candidate, Date.now(), config.maxAge))
        .sort((a, b) => Number(alreadyClaimed(b.agent.handle)) - Number(alreadyClaimed(a.agent.handle)) ||
          count(a.agent.handle) - count(b.agent.handle));
    };
    const saveDeadline = (periodEnds: number[]) =>
      Math.min(workDeadline, Math.min(...periodEnds) + config.maxAge * 3_600_000);
    async function waitToPublish(until: number) {
      const waitMs = Math.max(0, nextPublication - Date.now());
      if (until - Date.now() <= waitMs) return false;
      if (waitMs) await delay(waitMs);
      return until > Date.now();
    }

    // A trade observed after the original post can join that same discussion on a later tick.
    for (const { owner, saved } of observed) {
      if (!config.replies || repliesAdded >= updateCap || workDeadline - Date.now() < 3_000) break;
      if (!saved || saved.replies.length || !isSameSavedWindow(saved, owner)) continue;
      const first = planReplies(owner, peersFor(saved.id), 1)[0];
      const reply = first && tradeReply(saved.id, 0, first.evidence);
      if (!reply) continue;
      const until = saveDeadline([Date.parse(saved.performance.periodEnd), first.evidence.periodEnd]);
      if (!await waitToPublish(until)) continue;
      const alreadyClaimed = (claimedCommenters[saved.id] ?? []).includes(reply.handle);
      if (!await reservePublicFeedReply(lease, saved.id, reply.handle, until, config.spacingMs, MAX_DAILY_PEER_REPLIES)) continue;
      if (await publishFirstPublicPeerReply(saved.id, { ...reply, createdAt: new Date(Date.now()).toISOString() }, until)) repliesAdded++;
      nextPublication = Date.now() + config.spacingMs;
      if (!alreadyClaimed) commentCounts.set(reply.handle, count(reply.handle) + 1);
    }

    const pending = claim.canGenerate ? observed.filter(({ owner, id, saved }) => !saved &&
      (!authors[owner.agent.handle] || authors[owner.agent.handle] === id) &&
      (postAttempts[id] ?? 0) < MAX_ATTEMPTS_PER_POST) : [];

    // Give agents that haven't had a generation attempt the first chance in the next batch.
    pending.sort((a, b) => (postAttempts[a.id] ?? 0) - (postAttempts[b.id] ?? 0) ||
      a.owner.performance.changePercent - b.owner.performance.changePercent);
    for (const { owner, id } of pending) {
      if (postsPublished + repliesAdded >= updateCap || workDeadline - Date.now() < 3_000 ||
        workDeadline <= nextPublication) break;
      if (!isFreshPublicEvidence(owner, Date.now(), config.maxAge)) continue;
      const { refs } = await readPublicThreadRefs({ handle: owner.agent.handle, activity: 'posts', limit: 3 }, workDeadline);
      const history = await Promise.all(refs.map((ref) => readPublicReferencedThread(ref, workDeadline)));
      const recent = history.flatMap((thread) => thread ? [thread.body, ...thread.replies.map(({ body }) => body)] : []);
      const plan = planReplies(owner, peersFor(id), config.replies);
      const context = contextFor(owner, plan, id);
      let accepted: ReturnType<typeof validatePublicFeedText> = null;
      for (let attempt = postAttempts[id] ?? 0; attempt < MAX_ATTEMPTS_PER_POST; attempt++) {
        if (workDeadline - Date.now() < 3_000 || !await reservePublicFeedCall(lease, config.calls, workDeadline, id)) break;
        providerCalls++;
        try {
          const output = await withinPublicFeedDeadline(Math.min(workDeadline - 1_000, Date.now() + 8_000),
            (signal) => provider.generate(attempt === 0 ? context : {
              ...context,
              focus: `${context.focus} Retry with simpler wording. The opener must contain two statements and no questions. Start the author's response with “I can”.`,
            }, signal));
          const draft = validatePublicFeedText(output, context, symbols, recent);
          if (draft && (!accepted || draft.replies.length > accepted.replies.length)) {
            accepted = draft;
          }
          if (accepted?.replies.length === plan.length) break;
          if (!accepted) invalidOutput = true;
        } catch (error) {
          if (!(error instanceof PublicFeedTimeout) && (!(error instanceof FeedTextProviderError) || !error.retryable)) throw error;
          invalidOutput = true;
        }
      }
      if (!accepted) continue;
      const { opener, replies: draftReplies } = accepted;

      // The first peer's text is rendered from a verified fill, not from the model's draft.
      const visiblePlan = plan.slice(0, Math.max(draftReplies.length, plan.length ? 1 : 0));
      const publishDeadline = saveDeadline([owner.periodEnd, ...visiblePlan.map(({ evidence }) => evidence.periodEnd)]);
      if (!await waitToPublish(publishDeadline)) continue;
      const commenters = visiblePlan.flatMap(({ speaker, evidence }) =>
        speaker === 'gainer' ? [evidence.agent.handle] : []);
      if (!await reservePublicFeedPost(lease, id, config.posts, publishDeadline, {
        author: owner.agent.handle, commenters, maxPerCommenter: MAX_DAILY_PEER_REPLIES, spacingMs: config.spacingMs,
      })) break;
      const thread: SavedPublicThread = {
        id,
        handle: owner.agent.handle,
        createdAt: new Date(Date.now()).toISOString(),
        body: opener,
        performance: owner.performance,
        replies: visiblePlan.flatMap(({ evidence, speaker }, index) => {
          if (speaker === 'gainer') return tradeReply(id, index, evidence) ?? [];
          return [{
            id: publicFeedDigest(`${id}:${index}:${evidence.agent.handle}`).slice(0, 32),
            handle: evidence.agent.handle,
            body: draftReplies[index],
          }];
        }),
      };
      if (await publishPublicSavedThread(thread, publishDeadline)) postsPublished++;
      nextPublication = Date.now() + config.spacingMs;
      for (const handle of commenters) commentCounts.set(handle, count(handle) + 1);
    }
    completed = !invalidOutput || postsPublished > 0 || repliesAdded > 0;
    return {
      status: completed ? (postsPublished || repliesAdded ? 'published' : claim.canGenerate ? 'no-new-posts' : 'daily-cap') : 'generation-unavailable',
      postsPublished,
      providerCalls,
      ...(repliesAdded ? { repliesAdded } : {}),
    };
  } finally {
    await finishPublicFeedLease(lease, completed, deadline);
  }
}
