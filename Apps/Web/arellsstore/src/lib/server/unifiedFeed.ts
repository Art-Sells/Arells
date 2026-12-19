import type { FeedPage, FeedPost } from '../agentFeed';

const PAGE_SIZE = 12;
const TIME_CEILING = 9_999_999_999_999;

function cursorFor(post: FeedPost): string | null {
  const time = Date.parse(post.createdAt);
  if (!Number.isFinite(time) || !/^[a-f0-9]{32}$/.test(post.id)) return null;
  return `${String(TIME_CEILING - time).padStart(13, '0')}-${post.id}`;
}

/** Merge chronological feed pages that share the same descending timestamp-id cursor format. */
export function mergeFeedPages(
  pages: readonly FeedPage[],
  options: { pageSize?: number; postId?: string } = {},
): FeedPage {
  const pageSize = options.pageSize ?? PAGE_SIZE;
  const byId = new Map<string, FeedPost>();
  for (const page of pages) {
    for (const post of page.posts) {
      if (!byId.has(post.id)) byId.set(post.id, post);
    }
  }
  const sorted = [...byId.values()].sort(
    (a, b) => b.createdAt.localeCompare(a.createdAt) || a.id.localeCompare(b.id),
  );
  const windowPosts = sorted.slice(0, pageSize);
  const overflow = sorted.length > pageSize;
  const posts = [...windowPosts];
  if (options.postId && !posts.some(({ id }) => id === options.postId)) {
    const anchored = byId.get(options.postId);
    if (anchored) posts.push(anchored);
  }
  const sourceCursors = pages.flatMap(({ nextCursor }) => nextCursor ? [nextCursor] : []).sort();
  const hasMore = overflow || sourceCursors.length > 0;
  const lastInWindow = windowPosts.at(-1);
  const nextCursor = hasMore
    ? (lastInWindow ? cursorFor(lastInWindow) : sourceCursors[0] ?? null)
    : null;
  return { posts, nextCursor };
}
