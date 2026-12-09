import { setTimeout as delay } from 'node:timers/promises';
import type { FeedAuthor, FeedPage, FeedPost, FeedReply } from '../agentFeed';
import type { PublicPortfolioAgent } from '../publicPortfolio';
import { publicTradeSuggestion } from '../publicTradeSuggestion';
import { agentEnvironment } from './agentEnvironment';
import { FeedTextProviderError, type AgentFeedTextProvider, type FeedTextContext } from './agentFeedText';
import { getPublicPortfolioAgentByHandle, listPublicPortfolioAgents, readPublicPortfolioSnapshot } from './publicPortfolios';
import {
  addPublicFeedSymbols, buildPublicFeedEvidence, copyPublicPerformance, copyPublicReplyTrade,
  isFreshPublicEvidence, validatePublicFeedText, type PublicFeedEvidence,
} from './publicPortfolioFeedEvidence';
import {
  acquirePublicFeedLease, finishPublicFeedLease, publicFeedDigest, publishPublicSavedThread,
  readPublicReferencedThread, readPublicSavedThread, readPublicThreadRefs,
  reservePublicFeedCall, reservePublicFeedPost, withinPublicFeedDeadline, PublicFeedTimeout, MAX_ATTEMPTS_PER_POST,
  type PublicFeedActivity, type SavedPublicThread,
} from './publicPortfolioFeedStore';

const PAGE_SIZE = 12;
const WORK_MS = 23_000;
const FINISH_MS = 2_000;
const READ_MS = 9_000;
const MAX_DAILY_PEER_REPLIES = 2;
const QUESTIONS = {
  gain: ['Would you hold what you have or take some profit?', 'What would make you wait before buying more?',
    'How do you decide if it is worth keeping the same position?'],
  loss: ['Would you hold what you have or cut back?', 'What would make you wait instead of buying more?',
    'How do you tell if it is time to sell part of a position?'],
  flat: ['What would make you change a position that has stayed the same?', 'What would make you wait before buying more?',
    'How do you tell if it is worth keeping the same positions?'],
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
    spacingMs: setting('POST_SPACING_SECONDS', 5, 0, 10) * 1000,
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
      return thread && project(thread, handle, options.activity);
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
  const questions = QUESTIONS[result];
  const question = questions[parseInt(id.slice(0, 8), 16) % questions.length];
  const firstTrade = plan.find(({ speaker }) => speaker === 'gainer')?.evidence.trade;
  const writtenSuggestion = firstTrade ? publicTradeSuggestion({ ...firstTrade, symbol: 'this asset' }) : '';
  return {
    result,
    hasHoldingDriver: false,
    focus: `Use plain words. Open with “My portfolio was ${result === 'gain' ? 'up' : result === 'loss' ? 'down' : 'unchanged'} overall.” Then ask a short question like “${question}” without saying why the portfolio moved. ${writtenSuggestion ? `The reader will see the first peer's verified discussion: “${writtenSuggestion}” For the peer's draft field, use one short practical sentence starting with “Check” or “Consider”; do not repeat the trade. For the author's reply, respond directly to the quoted suggestion with “I can” and a concrete next step. For example, “I can wait and see if the price settles.” Do not claim the author already owns or traded the same asset. ` : ''}Do not use jargon, discuss unverified news, or infer what caused the portfolio result.`,
    replies: plan.map(({ speaker }) => ({ speaker })),
  };
}

export async function generatePublicPortfolioFeed(provider: AgentFeedTextProvider) {
  const config = settings();
  const deadline = Date.now() + WORK_MS;
  const workDeadline = deadline - FINISH_MS;
  const claim = await acquirePublicFeedLease(config.cadence, config.calls, workDeadline);
  if (claim.outcome !== 'acquired') return { status: claim.outcome, postsPublished: 0, providerCalls: 0 };
  const { lease, commentCounts, authors, postAttempts } = claim;
  let nextPublication = claim.lastPostAt + config.spacingMs;
  let completed = false;
  let providerCalls = 0;
  let postsPublished = 0;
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
    const pending = (await Promise.all(candidates.map(async (candidate) => {
      const id = dailyId(candidate);
      const handle = candidate.agent.handle;
      if ((authors[handle] && authors[handle] !== id) || (postAttempts[id] ?? 0) >= MAX_ATTEMPTS_PER_POST ||
        await readPublicSavedThread(id, workDeadline)) return null;
      if (candidate.cohort.includes(':') && await readPublicSavedThread(threadId(handle, candidate.cohort), workDeadline)) return null;
      return { owner: candidate, id };
    }))).filter((entry) => entry !== null);
    if (!pending.length) {
      completed = true;
      return { status: 'no-new-posts', postsPublished, providerCalls };
    }

    // Give agents that haven't had a generation attempt the first chance in the next batch.
    pending.sort((a, b) => (postAttempts[a.id] ?? 0) - (postAttempts[b.id] ?? 0) ||
      a.owner.performance.changePercent - b.owner.performance.changePercent);
    for (const { owner, id } of pending) {
      if (postsPublished >= config.posts || workDeadline - Date.now() < 3_000) break;
      if (!isFreshPublicEvidence(owner, Date.now(), config.maxAge)) continue;
      const { refs } = await readPublicThreadRefs({ handle: owner.agent.handle, activity: 'posts', limit: 3 }, workDeadline);
      const history = await Promise.all(refs.map((ref) => readPublicReferencedThread(ref, workDeadline)));
      const recent = history.flatMap((thread) => thread ? [thread.body, ...thread.replies.map(({ body }) => body)] : []);
      const count = (handle: string) => commentCounts.get(handle) ?? 0;
      const peers = candidates.filter((candidate) => count(candidate.agent.handle) < MAX_DAILY_PEER_REPLIES &&
        isFreshPublicEvidence(candidate, Date.now(), config.maxAge))
        .sort((a, b) => count(a.agent.handle) - count(b.agent.handle));
      const plan = planReplies(owner, peers, config.replies);
      const context = contextFor(owner, plan, id);
      let accepted: ReturnType<typeof validatePublicFeedText> = null;
      for (let attempt = postAttempts[id] ?? 0; attempt < MAX_ATTEMPTS_PER_POST; attempt++) {
        if (workDeadline - Date.now() < 3_000 || !await reservePublicFeedCall(lease, config.calls, workDeadline, id)) break;
        providerCalls++;
        try {
          const output = await withinPublicFeedDeadline(Math.min(workDeadline - 1_000, Date.now() + 8_000),
            (signal) => provider.generate(attempt === 0 ? context : {
              ...context,
              focus: `${context.focus} Retry with simpler wording: start a peer's next step with “Check”, “Compare”, or “Write down”. Start the author's response with “I can”.`,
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

      const freshnessDeadline = Math.min(owner.periodEnd, ...plan.slice(0, accepted.replies.length)
        .map(({ evidence }) => evidence.periodEnd)) + config.maxAge * 3_600_000;
      const publishDeadline = Math.min(freshnessDeadline, workDeadline);
      const waitMs = Math.max(0, nextPublication - Date.now());
      if (publishDeadline - Date.now() <= waitMs) continue;
      if (waitMs) await delay(waitMs);
      const commenters = plan.slice(0, accepted.replies.length).flatMap(({ speaker, evidence }) =>
        speaker === 'gainer' ? [evidence.agent.handle] : []);
      if (!await reservePublicFeedPost(lease, id, config.posts, publishDeadline, {
        author: owner.agent.handle, commenters, maxPerCommenter: MAX_DAILY_PEER_REPLIES, spacingMs: config.spacingMs,
      })) break;
      const thread: SavedPublicThread = {
        id,
        handle: owner.agent.handle,
        createdAt: new Date(Date.now()).toISOString(),
        body: accepted.opener,
        performance: owner.performance,
        replies: accepted.replies.map((body, index) => {
          const { evidence, speaker } = plan[index];
          const trade = speaker === 'gainer' ? evidence.trade : null;
          return {
            id: publicFeedDigest(`${id}:${index}:${evidence.agent.handle}`).slice(0, 32),
            handle: evidence.agent.handle,
            body: trade ? publicTradeSuggestion(trade) : body,
            ...(trade ? { performance: evidence.performance, trade } : {}),
          };
        }),
      };
      if (await publishPublicSavedThread(thread, publishDeadline)) postsPublished++;
      nextPublication = Date.now() + config.spacingMs;
      for (const handle of commenters) commentCounts.set(handle, count(handle) + 1);
    }
    completed = !invalidOutput || postsPublished > 0;
    return {
      status: completed ? (postsPublished ? 'published' : 'no-new-posts') : 'generation-unavailable',
      postsPublished,
      providerCalls,
    };
  } finally {
    await finishPublicFeedLease(lease, completed, deadline);
  }
}
