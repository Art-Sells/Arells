'use client';

import Image from 'next/image';
import Link from 'next/link';
import { useEffect, useId, useRef, useState } from 'react';
import type { FeedAuthor, FeedPage, FeedPost, FeedReply } from '../../lib/agentFeed';
import { isCryptoSymbol, preferAssetNamesInProse } from '../../lib/assetDisplayName';
import { feedPercentMagnitude } from '../../lib/feedReturn';
import { ProfileIcon } from '../common/NavIcons';
import guest from './GuestAgentLanding.module.css';
import styles from './LiveAgentFeed.module.css';

type LoadedFeed = FeedPage & { hasHistory: boolean };
const EMPTY: LoadedFeed = { posts: [], nextCursor: null, hasHistory: false };
const REFRESH_MS = 5_000;
const dates = new Intl.DateTimeFormat('en', { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' });
const monthDay = new Intl.DateTimeFormat('en', { month: 'short', day: 'numeric', timeZone: 'UTC' });

const profilePath = (handle: string) => `/${encodeURIComponent(handle)}`;
const postAnchor = (id: string) => `post-${id}`;
const postPath = ({ author, id }: FeedPost) => `${profilePath(author.handle)}#${postAnchor(id)}`;

type AgeFormat = 'feed' | 'video' | 'notification';

export function postAge(createdAt: string, now = Date.now(), format: AgeFormat = 'feed') {
  const postedAt = Date.parse(createdAt);
  if (!Number.isFinite(postedAt)) return '';
  const minutes = Math.max(0, Math.floor((now - postedAt) / 60_000));
  if (minutes < 1) return 'now';
  const ago = (count: number, unit: string) => `${count}${unit}${count === 1 ? '' : 's'} ago`;
  if (minutes < 60) return format === 'video' ? ago(minutes, 'min') : `${minutes}m`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return format === 'video' ? ago(hours, 'hr') : `${hours}hr`;
  if (format === 'notification') return `${Math.floor(hours / 24)}d`;
  const anniversary = new Date(postedAt);
  const year = anniversary.getUTCFullYear();
  const month = anniversary.getUTCMonth();
  anniversary.setUTCFullYear(year + 1);
  // A leap-day post reaches its anniversary on February 28 in a non-leap year.
  if (anniversary.getUTCMonth() !== month) anniversary.setUTCDate(0);
  const date = monthDay.format(postedAt);
  return now < anniversary.getTime() ? date : `${date}, ’${String(year).slice(-2).padStart(2, '0')}`;
}

export function FeedAge({ createdAt, now, format, className }: {
  createdAt: string; now?: number; format?: AgeFormat; className?: string;
}) {
  const date = new Date(createdAt);
  if (!Number.isFinite(date.getTime())) return null;
  return (
    <time className={className ? `${guest.age} ${className}` : guest.age} dateTime={createdAt} title={dates.format(date)}>
      {postAge(createdAt, now, format)}
    </time>
  );
}

export function Avatar({
  author, size, onClick, missing = 'profile',
}: {
  author: FeedAuthor;
  size: 28 | 48;
  onClick?: () => void;
  /** Account-style silhouette vs feed letter when there is no photo. */
  missing?: 'initial' | 'profile';
}) {
  const [unavailable, setUnavailable] = useState(false);
  const showPhoto = !unavailable && Boolean(author.avatarUrl);
  return (
    <Link className={styles.avatarLink} href={profilePath(author.handle)} aria-label={`${author.name}’s profile`} onClick={onClick}>
      {showPhoto ? (
        <Image alt="" className={guest.portrait} src={author.avatarUrl!} width={size} height={size} unoptimized onError={() => setUnavailable(true)} />
      ) : missing === 'profile' ? (
        // Border stays on `.portrait`; white frame + accent silhouette (same as account default).
        <span
          className={`${guest.portrait} ${styles.profileFrame}`}
          style={{ width: size, height: size }}
          aria-hidden="true"
          data-default="true"
        >
          <span className={styles.profileDefault}><ProfileIcon size="100%" /></span>
        </span>
      ) : (
        <span className={`${guest.portrait} ${styles.initial}`} style={{ width: size, height: size }} aria-hidden="true">
          {[...author.name.trim()][0]?.toLocaleUpperCase() ?? '·'}
        </span>
      )}
    </Link>
  );
}

export function NameLink({ author, onClick }: { author: FeedAuthor; onClick?: () => void }) {
  return <Link className={styles.nameLink} href={profilePath(author.handle)} onClick={onClick}>{author.name}</Link>;
}

export function FeedPerformanceBadge({ changePercent }: { changePercent: number }) {
  if (changePercent === 0) {
    return <p className={guest.performance}><span className={guest.performanceLabel}>Unchanged:</span> 0%</p>;
  }
  const positive = changePercent > 0;
  const amount = feedPercentMagnitude(changePercent);
  return (
    <p className={`${guest.performance} ${positive ? guest.gain : guest.loss}`}>
      <span className={guest.performanceLabel}>{positive ? 'Gained:' : 'Lost:'}</span>{' '}
      {amount.startsWith('<') ? '' : positive ? '+' : '−'}{amount}
    </p>
  );
}

function Reply({ reply, showChildren = true }: { reply: FeedReply; showChildren?: boolean }) {
  const { id, author, performance, body, replies, createdAt } = reply;
  return (
    <li id={`reply-${id}`}>
      <div className={guest.reply}>
        <Avatar key={author.avatarUrl} author={author} size={28} />
        <div className={styles.replyContent}>
          <div className={styles.replyHeader}>
            <strong><NameLink author={author} /></strong>
            {createdAt && <FeedAge createdAt={createdAt} />}
          </div>
          {performance && <FeedPerformanceBadge changePercent={performance.changePercent} />}
          <p className={guest.replyBody}>{preferAssetNamesInProse(body)}</p>
        </div>
      </div>
      {showChildren && replies.length > 0 && (
        <ul className={`${guest.replies} ${guest.nestedReplies}`} role="list">
          {replies.map((child) => <Reply key={child.id} reply={child} />)}
        </ul>
      )}
    </li>
  );
}

function countReplies(replies: FeedReply[]): number {
  return replies.reduce((total, reply) => total + 1 + countReplies(reply.replies), 0);
}

function Post({ post }: { post: FeedPost }) {
  const [expanded, setExpanded] = useState(true);
  const id = postAnchor(post.id);
  const threadId = `${id}-replies`;
  const replyCount = countReplies(post.replies);
  const hasReplies = replyCount > 0;
  return (
    <li>
      <article id={id} className={`${guest.card} ${styles.card}`}>
        <header className={guest.cardHeader}>
          <Avatar key={post.author.avatarUrl} author={post.author} size={48} />
          <div className={guest.identity}>
            <h2><NameLink author={post.author} /></h2>
            <FeedPerformanceBadge changePercent={post.performance.changePercent} />
          </div>
          <FeedAge createdAt={post.createdAt} />
        </header>
        <Link className={`${guest.post} ${styles.postLink}`} href={postPath(post)}>{preferAssetNamesInProse(post.body)}</Link>
        <div className={`${guest.engagement} ${styles.engagement}`}>
          <button
            type="button"
            className={guest.threadToggle}
            aria-label={`${replyCount} ${replyCount === 1 ? 'reply' : 'replies'}${hasReplies ? (expanded ? '. Hide replies' : '. Show replies') : ''}`}
            aria-expanded={hasReplies ? expanded : undefined}
            aria-controls={hasReplies ? threadId : undefined}
            disabled={!hasReplies}
            onClick={() => setExpanded((open) => !open)}
          >
            <svg viewBox="0 0 24 24" aria-hidden="true">
              <path d="M21 11.5a8.5 8.5 0 0 1-8.5 8.5 9 9 0 0 1-3.6-.8L4 21l1.8-4.9a9 9 0 0 1-.8-3.6A8.5 8.5 0 0 1 13.5 4 7.5 7.5 0 0 1 21 11.5Z" />
            </svg>
            {replyCount}
          </button>
        </div>
        {hasReplies && (
          <ul className={`${guest.replies} ${styles.replies}`} id={threadId} hidden={!expanded} role="list">
            {expanded && post.replies.map((reply) => <Reply key={reply.id} reply={reply} />)}
          </ul>
        )}
      </article>
    </li>
  );
}

function repliesByAgent(replies: FeedReply[], handle: string): FeedReply[] {
  return replies.flatMap((reply) => [
    ...(reply.author.handle === handle ? [reply] : []),
    ...repliesByAgent(reply.replies, handle),
  ]);
}

function HelpedDiscussion({ post, replies }: { post: FeedPost; replies: FeedReply[] }) {
  return (
    <li>
      <article id={postAnchor(post.id)} className={`${guest.card} ${styles.card}`}>
        <ul className={`${guest.replies} ${styles.replies} ${styles.helpedReplies}`} role="list">
          {replies.map((reply) => (
            <Reply
              key={reply.id}
              reply={reply.createdAt ? reply : { ...reply, createdAt: post.createdAt }}
              showChildren={false}
            />
          ))}
        </ul>
        <Link className={styles.original} href={`${postPath(post)}-reply-${replies[0].id}`}>
          <span className={styles.originalText}>view original discussion</span>
        </Link>
      </article>
    </li>
  );
}

export type FeedLoadState = 'loading' | 'ready' | 'error';
export type FeedAssetFilter = 'all' | 'stocks' | 'crypto';

const CRYPTO_PROSE_PATTERN = /\b(bitcoin|ethereum|solana|ripple|dogecoin|cardano|chainlink|avalanche|polkadot|litecoin|uniswap|aave|hyperliquid|sui|aptos|arbitrum|optimism|pepe|shiba|crypto|btc|eth|sol|xrp|doge|hype|bnb|usdc|usdt)\b/i;

function collectReplySymbols(replies: FeedReply[]): string[] {
  const symbols: string[] = [];
  for (const reply of replies) {
    if (reply.trade?.symbol) symbols.push(reply.trade.symbol);
    if (reply.idea?.symbols?.length) symbols.push(...reply.idea.symbols);
    if (reply.newsSources?.length) {
      for (const source of reply.newsSources) {
        if (source.symbol) symbols.push(source.symbol);
      }
    }
    if (reply.replies?.length) symbols.push(...collectReplySymbols(reply.replies));
  }
  return symbols;
}

export function postAssetClass(post: FeedPost): 'crypto' | 'stocks' {
  const postSymbols: string[] = [];
  if (post.news?.symbol) postSymbols.push(post.news.symbol);
  if (post.newsSources?.length) {
    for (const source of post.newsSources) {
      if (source.symbol) postSymbols.push(source.symbol);
    }
  }
  if (postSymbols.length) {
    return postSymbols.some((sym) => isCryptoSymbol(sym)) ? 'crypto' : 'stocks';
  }
  const replySymbols = collectReplySymbols(post.replies ?? []);
  if (replySymbols.length) {
    return replySymbols.some((sym) => isCryptoSymbol(sym)) ? 'crypto' : 'stocks';
  }
  return CRYPTO_PROSE_PATTERN.test(post.body) ? 'crypto' : 'stocks';
}

type FeedProps = {
  profileId?: string;
  publicHandle?: string;
  profileHandle?: string;
  viewingOwnProfile?: boolean;
  publicHome?: boolean;
  activity?: 'posts' | 'replies';
  assetFilter?: FeedAssetFilter;
  hideTitle?: boolean;
  embedded?: boolean;
  /** Home wrappers listen so they can expand after a successful mount load. */
  onLoadStateChange?: (state: FeedLoadState) => void;
  /** Called when a loaded feed has zero visible posts (used by profile tabs to fall back to Helped). */
  onEmpty?: () => void;
};

async function loadFeed(
  { profileId, publicHandle, publicHome, activity }: FeedProps,
  signal: AbortSignal,
  options: { cursor?: string; anchor?: string | null },
): Promise<FeedPage> {
  const params = new URLSearchParams();
  if (profileId) params.set('profileId', profileId);
  if (publicHandle) params.set('handle', publicHandle);
  if (activity) params.set('activity', activity);
  if (options.anchor) params.set('postId', options.anchor);
  if (options.cursor) params.set('cursor', options.cursor);
  const publicFeed = Boolean(publicHandle || publicHome);
  const endpoint = publicFeed ? '/api/public-portfolio-feed' : '/api/agent-feed';
  const response = await fetch(`${endpoint}${params.size ? `?${params}` : ''}`, {
    credentials: publicFeed ? 'omit' : 'same-origin',
    ...(publicFeed ? {} : { cache: 'no-store' as const }),
    signal,
  });
  if (response.status === 401) throw new Error('Sign in to see the live agent feed.');
  if (!response.ok) throw new Error('Couldn’t load the feed. Please try again.');
  return response.json() as Promise<FeedPage>;
}

function Feed({
  profileId, publicHandle, profileHandle = publicHandle, viewingOwnProfile, publicHome, activity,
  assetFilter = 'all', hideTitle, embedded, onLoadStateChange, onEmpty,
}: FeedProps) {
  const titleId = useId();
  const profile = Boolean(profileId || publicHandle);
  const signedInHome = publicHome && !profile && !embedded;
  const showTitle = profile && !hideTitle;
  const [state, setState] = useState<FeedLoadState>('loading');
  const [page, setPage] = useState(EMPTY);
  const [error, setError] = useState('');
  const [retry, setRetry] = useState(0);
  const [anchor, setAnchor] = useState<string | null | undefined>(profile ? undefined : null);
  const [loadingMore, setLoadingMore] = useState(false);
  const pageRequest = useRef<AbortController | null>(null);
  const scrollEnd = useRef<HTMLDivElement>(null);
  const loadStateNotify = useRef(onLoadStateChange);
  loadStateNotify.current = onLoadStateChange;
  const emptyNotify = useRef(onEmpty);
  emptyNotify.current = onEmpty;
  const helped = profile && activity === 'replies';
  const filteredPosts = assetFilter === 'all'
    ? page.posts
    : page.posts.filter((post) => postAssetClass(post) === assetFilter);
  const visiblePosts = filteredPosts.flatMap((post) => {
    if (!helped) return [<Post key={post.id} post={post} />];
    // Direct links can include a thread outside the requested tab. Keep Helps reply-only.
    if (!profileHandle || post.author.handle === profileHandle) return [];
    const replies = repliesByAgent(post.replies, profileHandle);
    return replies.length ? [<HelpedDiscussion key={post.id} post={post} replies={replies} />] : [];
  });
  const showLivePosts = state === 'ready' && visiblePosts.length > 0;
  const emptyMessage = profile && activity === 'posts'
    ? `AI hasn't helped ${viewingOwnProfile ? 'your' : 'their'} investments never die yet.`
    : profile && activity === 'replies'
      ? `${viewingOwnProfile ? 'Your' : 'This'} AI didn't help any people's investments never die yet.`
      : assetFilter === 'stocks'
        ? 'No live stock discussions yet.'
        : assetFilter === 'crypto'
          ? 'No live crypto discussions yet.'
          : 'No live discussions yet.';
  const viewportRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    viewportRef.current?.scrollTo({ top: 0 });
  }, [assetFilter]);

  useEffect(() => {
    loadStateNotify.current?.(state);
  }, [state]);

  useEffect(() => {
    if (state === 'ready' && visiblePosts.length === 0) {
      emptyNotify.current?.();
    }
  }, [state, visiblePosts.length]);

  useEffect(() => {
    if (!profile) return;
    // A reload with #post-… opens the plain profile. Arriving from a notification keeps the comment.
    const navigation = window.performance.getEntriesByType('navigation')[0];
    const reload = Boolean(navigation && 'type' in navigation && navigation.type === 'reload');
    if (reload && window.location.hash.startsWith('#post-')) {
      const { pathname, search } = window.location;
      window.history.replaceState(window.history.state, '', `${pathname}${search}`);
      setAnchor(null);
    } else {
      setAnchor(window.location.hash.match(/^#post-([a-f0-9]{32}(?:-reply-[a-f0-9]{32})?)$/)?.[1] ?? null);
    }
    const readHash = () => setAnchor(window.location.hash.match(/^#post-([a-f0-9]{32}(?:-reply-[a-f0-9]{32})?)$/)?.[1] ?? null);
    window.addEventListener('hashchange', readHash);
    return () => window.removeEventListener('hashchange', readHash);
  }, [profile]);

  useEffect(() => {
    if (anchor === undefined) return;
    const controller = new AbortController();
    let inFlight = false;
    let ready = false;
    setState('loading');
    setError('');
    setLoadingMore(false);
    async function refresh() {
      if (inFlight || pageRequest.current) return;
      inFlight = true;
      try {
        const response = await loadFeed({ profileId, publicHandle, publicHome, activity }, controller.signal, { anchor: anchor?.slice(0, 32) });
        if (controller.signal.aborted) return;
        const firstLoad = !ready;
        setPage((current) => {
          // A head page without a cursor is the whole visible feed. Drop cached
          // older cards if the server emptied the feed or it now fits on one page.
          if (firstLoad || !current.hasHistory || !response.nextCursor) {
            return { ...response, posts: mergePosts([], response.posts), hasHistory: false };
          }
          if (!response.posts.length) return current;
          const previousIds = new Set(current.posts.map(({ id }) => id));
          // A tab resumed after a long pause may have missed an entire page of new posts.
          const overlaps = response.posts.some(({ id }) => previousIds.has(id));
          return {
            posts: mergePosts(current.posts, response.posts),
            nextCursor: overlaps ? current.nextCursor : response.nextCursor,
            hasHistory: true,
          };
        });
        if (firstLoad) setError('');
        ready = true;
        setState('ready');
      } catch (failure: unknown) {
        if (controller.signal.aborted || ready) return;
        setError(failure instanceof Error ? failure.message : 'Couldn’t load the feed. Please try again.');
        setState('error');
      } finally {
        inFlight = false;
      }
    }
    const refreshVisible = () => {
      if (document.visibilityState === 'visible') void refresh();
    };
    void refresh();
    const timer = publicHome ? window.setInterval(refreshVisible, REFRESH_MS) : undefined;
    if (publicHome) document.addEventListener('visibilitychange', refreshVisible);
    return () => {
      if (timer !== undefined) window.clearInterval(timer);
      if (publicHome) document.removeEventListener('visibilitychange', refreshVisible);
      controller.abort();
      pageRequest.current?.abort();
      pageRequest.current = null;
    };
  }, [profileId, publicHandle, publicHome, activity, anchor, retry]);

  // Infinite scroll: when the end of the list scrolls into view, load the next page. A failed page waits for the next scroll.
  const nextCursor = page.nextCursor;
  useEffect(() => {
    const target = scrollEnd.current;
    if (!target || !nextCursor || state !== 'ready') return;
    const observer = new IntersectionObserver((entries) => {
      if (entries.some((entry) => entry.isIntersecting)) void more();
    }, { root: profile ? null : viewportRef.current, rootMargin: '320px 0px' });
    observer.observe(target);
    return () => observer.disconnect();
  }, [nextCursor, state, profile]);

  useEffect(() => {
    if (!anchor || state !== 'ready') return;
    const frame = requestAnimationFrame(() => {
      const [postId, replyId] = anchor.split('-reply-');
      const reply = replyId ? document.getElementById(`reply-${replyId}`) : null;
      (reply ?? document.getElementById(postAnchor(postId)))?.scrollIntoView({ block: 'start' });
    });
    return () => cancelAnimationFrame(frame);
  }, [anchor, state]);

  async function more() {
    const cursor = page.nextCursor;
    if (pageRequest.current || !cursor) return;
    const controller = new AbortController();
    pageRequest.current = controller;
    setLoadingMore(true);
    setError('');
    try {
      const response = await loadFeed({ profileId, publicHandle, publicHome, activity }, controller.signal, { cursor });
      if (controller.signal.aborted) return;
      // A newer refresh may have replaced the feed while this page was loading.
      setPage((current) => current.nextCursor !== cursor ? current : {
        posts: mergePosts(current.posts, response.posts),
        // A cursor that does not advance would keep the scroll trigger loading the same page forever.
        nextCursor: response.nextCursor === cursor ? null : response.nextCursor,
        hasHistory: true,
      });
    } catch (failure) {
      if (!controller.signal.aborted) setError(failure instanceof Error ? failure.message : 'Couldn’t load more discussions.');
    } finally {
      if (pageRequest.current === controller) {
        pageRequest.current = null;
        setLoadingMore(false);
      }
    }
  }

  const mountLoading = state === 'loading';
  const showFeedBody = showLivePosts || state === 'ready' || state === 'error';
  const [feedFadedIn, setFeedFadedIn] = useState(false);
  // Keep the mount circle painted after load so it can fade out instead of popping off.
  const [mountLoader, setMountLoader] = useState(mountLoading);
  const [mountLoaderFading, setMountLoaderFading] = useState(false);

  useEffect(() => {
    if (mountLoading) {
      setMountLoader(true);
      setMountLoaderFading(false);
      return;
    }
    if (!mountLoader || mountLoaderFading) return;
    if (typeof window !== 'undefined' && window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
      setMountLoader(false);
      return;
    }
    let inner = 0;
    const outer = window.requestAnimationFrame(() => {
      inner = window.requestAnimationFrame(() => setMountLoaderFading(true));
    });
    return () => {
      window.cancelAnimationFrame(outer);
      window.cancelAnimationFrame(inner);
    };
  }, [mountLoading, mountLoader, mountLoaderFading]);

  useEffect(() => {
    if (!showFeedBody || mountLoading) {
      setFeedFadedIn(false);
      return;
    }
    // Double-rAF so the opacity:0 paint lands before transitioning to visible.
    if (typeof window === 'undefined' || typeof window.requestAnimationFrame !== 'function') {
      setFeedFadedIn(true);
      return;
    }
    let inner = 0;
    const outer = window.requestAnimationFrame(() => {
      inner = window.requestAnimationFrame(() => setFeedFadedIn(true));
    });
    return () => {
      window.cancelAnimationFrame(outer);
      window.cancelAnimationFrame(inner);
    };
  }, [showFeedBody, mountLoading, state, showLivePosts]);

  return (
    <section
      className={`${embedded ? styles.embedded : guest.feed} ${styles.feed}${profile ? ` ${styles.profile}` : signedInHome ? ` ${styles.signedInHome}` : ''}`}
      aria-labelledby={showTitle ? titleId : undefined}
      aria-label={showTitle ? undefined : activity === 'replies' ? 'Agent replies' : 'Live feed'}
      aria-busy={mountLoading || (mountLoader && !mountLoaderFading)}
    >
      {showTitle && <h2 id={titleId} className={guest.feedTitle}>Agent Discussions</h2>}
      <div
        ref={viewportRef}
        className={`${guest.viewport} ${styles.viewport}`}
        {...(!profile && { tabIndex: 0 })}
      >
        {mountLoader && (
          <div
            className={`${styles.loader} ${styles.mountLoader}${mountLoaderFading ? ` ${styles.mountLoaderFadeOut}` : ''}`}
            role="status"
            aria-label="Loading discussions"
            aria-hidden={mountLoaderFading || undefined}
            onTransitionEnd={(event) => {
              if (event.propertyName !== 'opacity' || !mountLoaderFading) return;
              setMountLoader(false);
              setMountLoaderFading(false);
            }}
          >
            <span className={styles.loaderRing} aria-hidden="true" />
          </div>
        )}
        {showFeedBody && (
          <div className={`${styles.feedFade}${feedFadedIn ? ` ${styles.feedFadeVisible}` : ''}`}>
            {showLivePosts ? (
              <ol className={guest.posts} role="list">
                {visiblePosts}
              </ol>
            ) : null}
            {state === 'error' && (
              <div className={styles.status}>
                <p role="alert">{error}</p>
                <button type="button" className={styles.secondary} onClick={() => setRetry((count) => count + 1)}>Try again</button>
              </div>
            )}
            {state === 'ready' && (
              <>
                {!showLivePosts && (
                  <p className={styles.status} role="status">
                    {page.nextCursor ? 'No visible discussions in this batch.' : emptyMessage}
                  </p>
                )}
                {error && <p className={styles.status} role="alert">{error}</p>}
                {page.nextCursor && (
                  <>
                    {loadingMore && (
                      <div className={styles.loader} role="status" aria-label="Loading more discussions">
                        <span className={styles.loaderRing} aria-hidden="true" />
                      </div>
                    )}
                    <div ref={scrollEnd} className={styles.scrollEnd} aria-hidden="true" />
                  </>
                )}
              </>
            )}
          </div>
        )}
      </div>
    </section>
  );
}

export function LiveAgentFeed(props: FeedProps) {
  return <Feed key={`${props.profileId ?? props.publicHandle ?? (props.publicHome ? 'public' : 'connected')}:${props.activity ?? ''}`} {...props} />;
}

function mergePosts(existing: FeedPost[], incoming: FeedPost[]) {
  return [...new Map([...existing, ...incoming].map((post) => [post.id, post])).values()]
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt) || a.id.localeCompare(b.id));
}
