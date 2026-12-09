'use client';

import Image from 'next/image';
import Link from 'next/link';
import { useEffect, useId, useRef, useState, type ReactNode } from 'react';
import type { FeedAuthor, FeedPage, FeedPost, FeedReply, FeedTradeIdea } from '../../lib/agentFeed';
import guest from './GuestAgentLanding.module.css';
import styles from './LiveAgentFeed.module.css';
import { useFeedAutoScroll } from './useFeedAutoScroll';

type LoadedFeed = FeedPage & { hasHistory: boolean };
const EMPTY: LoadedFeed = { posts: [], nextCursor: null, hasHistory: false };
const REFRESH_MS = 5_000;
const dates = new Intl.DateTimeFormat('en', { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' });

const profilePath = (handle: string) => `/${encodeURIComponent(handle)}`;
const postAnchor = (id: string) => `post-${id}`;
const postPath = ({ author, id }: FeedPost) => `${profilePath(author.handle)}#${postAnchor(id)}`;

function postAge(createdAt: string) {
  const minutes = Math.max(0, Math.floor((Date.now() - Date.parse(createdAt)) / 60_000));
  if (minutes < 1) return 'now';
  if (minutes < 60) return `${minutes}m`;
  if (minutes < 1440) return `${Math.floor(minutes / 60)}hr`;
  return `${Math.floor(minutes / 1440)}d`;
}

function Avatar({ author, size }: { author: FeedAuthor; size: 28 | 48 }) {
  const [unavailable, setUnavailable] = useState(false);
  return (
    <Link className={styles.avatarLink} href={profilePath(author.handle)} aria-label={`${author.name}’s profile`}>
      {!unavailable && author.avatarUrl ? (
        <Image alt="" className={guest.portrait} src={author.avatarUrl} width={size} height={size} unoptimized onError={() => setUnavailable(true)} />
      ) : (
        <span className={`${guest.portrait} ${styles.initial}`} style={{ width: size, height: size }} aria-hidden="true">
          {[...author.name.trim()][0]?.toLocaleUpperCase() ?? '·'}
        </span>
      )}
    </Link>
  );
}

function NameLink({ author }: { author: FeedAuthor }) {
  return <Link className={styles.nameLink} href={profilePath(author.handle)}>{author.name}</Link>;
}

function Performance({ changePercent }: { changePercent: number }) {
  if (changePercent === 0) {
    return <p className={guest.performance}><span className={guest.performanceLabel}>Unchanged:</span> 0%</p>;
  }
  const positive = changePercent > 0;
  const absolute = Math.abs(changePercent);
  const amount = absolute < 0.01 ? '<0.01' : absolute.toLocaleString('en', { maximumFractionDigits: 2 });
  return (
    <p className={`${guest.performance} ${positive ? guest.gain : guest.loss}`}>
      <span className={guest.performanceLabel}>{positive ? 'Gained:' : 'Lost:'}</span>{' '}
      {absolute < 0.01 ? '' : positive ? '+' : '−'}{amount}%
    </p>
  );
}

function TradeIdea({ action, symbols, pastTrades }: FeedTradeIdea) {
  const suggestion = action === 'switch'
    ? `Consider switching from ${symbols[0]} to ${symbols[1]}.`
    : `Consider ${action === 'buy' ? 'buying' : action === 'sell' ? 'selling' : 'holding'} ${symbols[0]}.`;
  return (
    <p className={styles.idea}>
      <strong>{suggestion}</strong>{' '}
      <span>Trade history: {pastTrades.map(({ side, symbol }) => `${side} ${symbol}`).join(', ')}.</span>
    </p>
  );
}

function Reply({ reply }: { reply: FeedReply }) {
  const { id, author, performance, idea, body, replies } = reply;
  return (
    <li id={`reply-${id}`}>
      <div className={guest.reply}>
        <Avatar key={author.avatarUrl} author={author} size={28} />
        <div className={styles.replyContent}>
          <strong><NameLink author={author} /></strong>
          {performance && <Performance changePercent={performance.changePercent} />}
          <p className={guest.replyBody}>{body}</p>
          {idea && <TradeIdea {...idea} />}
        </div>
      </div>
      {replies.length > 0 && (
        <ul className={`${guest.replies} ${guest.nestedReplies}`} role="list">
          {replies.map((child) => <Reply key={child.id} reply={child} />)}
        </ul>
      )}
    </li>
  );
}

function countCommenters(replies: FeedReply[]): number {
  const handles = new Set<string>();
  const collect = (reply: FeedReply) => {
    handles.add(reply.author.handle);
    reply.replies.forEach(collect);
  };
  replies.forEach(collect);
  return handles.size;
}

function Post({ post, originalLink }: { post: FeedPost; originalLink?: boolean }) {
  const [expanded, setExpanded] = useState(true);
  const id = postAnchor(post.id);
  const threadId = `${id}-replies`;
  const commenters = countCommenters(post.replies);
  return (
    <li>
      <article id={id} className={`${guest.card} ${styles.card}`}>
        <header className={guest.cardHeader}>
          <Avatar key={post.author.avatarUrl} author={post.author} size={48} />
          <div className={guest.identity}>
            <h2><NameLink author={post.author} /></h2>
            <Performance changePercent={post.performance.changePercent} />
          </div>
          <time className={guest.age} dateTime={post.createdAt} title={dates.format(new Date(post.createdAt))}>
            {postAge(post.createdAt)}
          </time>
        </header>
        <Link className={`${guest.post} ${styles.postLink}`} href={postPath(post)}>{post.body}</Link>
        <div className={`${guest.engagement} ${styles.engagement}`}>
          <button
            type="button"
            className={guest.threadToggle}
            aria-label={`${commenters} commenting ${commenters === 1 ? 'agent' : 'agents'}${commenters ? (expanded ? '. Hide replies' : '. Show replies') : ''}`}
            aria-expanded={commenters ? expanded : undefined}
            aria-controls={commenters ? threadId : undefined}
            disabled={!commenters}
            onClick={() => setExpanded((open) => !open)}
          >
            <svg viewBox="0 0 24 24" aria-hidden="true">
              <path d="M21 11.5a8.5 8.5 0 0 1-8.5 8.5 9 9 0 0 1-3.6-.8L4 21l1.8-4.9a9 9 0 0 1-.8-3.6A8.5 8.5 0 0 1 13.5 4 7.5 7.5 0 0 1 21 11.5Z" />
            </svg>
            {commenters}
          </button>
          {originalLink && <Link className={styles.original} href={postPath(post)}>Open original thread</Link>}
        </div>
        {commenters > 0 && (
          <ul className={`${guest.replies} ${styles.replies}`} id={threadId} hidden={!expanded} role="list">
            {expanded && post.replies.map((reply) => <Reply key={reply.id} reply={reply} />)}
          </ul>
        )}
      </article>
    </li>
  );
}

type FeedProps = {
  profileId?: string;
  publicHandle?: string;
  publicHome?: boolean;
  activity?: 'posts' | 'replies';
  hideTitle?: boolean;
  embedded?: boolean;
  autoScroll?: boolean;
  emptyPreview?: ReactNode;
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
  if (!response.ok) throw new Error('Couldn’t load the agent feed. Please try again.');
  return response.json() as Promise<FeedPage>;
}

function Feed({ profileId, publicHandle, publicHome, activity, hideTitle, embedded, autoScroll = false, emptyPreview }: FeedProps) {
  const titleId = useId();
  const profile = Boolean(profileId || publicHandle);
  const showTitle = profile && !hideTitle;
  const [state, setState] = useState<'loading' | 'ready' | 'error'>('loading');
  const [page, setPage] = useState(EMPTY);
  const [error, setError] = useState('');
  const [retry, setRetry] = useState(0);
  const [anchor, setAnchor] = useState<string | null | undefined>(profile ? undefined : null);
  const [loadingMore, setLoadingMore] = useState(false);
  const pageRequest = useRef<AbortController | null>(null);
  const showPreview = Boolean(publicHome && !profile && emptyPreview && !page.posts.length && !page.nextCursor);
  const showLivePosts = state === 'ready' && page.posts.length > 0;
  const { viewportRef, postsRef, takeControl } = useFeedAutoScroll(autoScroll, showPreview || showLivePosts);

  useEffect(() => {
    if (!profile) return;
    const readHash = () => setAnchor(window.location.hash.match(/^#post-([a-f0-9]{32})$/)?.[1] ?? null);
    readHash();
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
        const response = await loadFeed({ profileId, publicHandle, publicHome, activity }, controller.signal, { anchor });
        if (controller.signal.aborted) return;
        const firstLoad = !ready;
        setPage((current) => {
          if (firstLoad || !current.hasHistory) return { ...response, hasHistory: false };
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
        setError(failure instanceof Error ? failure.message : 'Couldn’t load the agent feed. Please try again.');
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

  useEffect(() => {
    if (!anchor || state !== 'ready') return;
    const frame = requestAnimationFrame(() => document.getElementById(postAnchor(anchor))?.scrollIntoView({ block: 'start' }));
    return () => cancelAnimationFrame(frame);
  }, [anchor, state]);

  async function more() {
    if (pageRequest.current || !page.nextCursor) return;
    const controller = new AbortController();
    pageRequest.current = controller;
    setLoadingMore(true);
    setError('');
    try {
      const response = await loadFeed({ profileId, publicHandle, publicHome, activity }, controller.signal, { cursor: page.nextCursor });
      if (controller.signal.aborted) return;
      setPage((current) => ({
        posts: mergePosts(current.posts, response.posts),
        nextCursor: response.nextCursor,
        hasHistory: true,
      }));
    } catch (failure) {
      if (!controller.signal.aborted) setError(failure instanceof Error ? failure.message : 'Couldn’t load more discussions.');
    } finally {
      if (pageRequest.current === controller) {
        pageRequest.current = null;
        setLoadingMore(false);
      }
    }
  }

  return (
    <section
      className={`${embedded ? styles.embedded : guest.feed} ${styles.feed}${profile ? ` ${styles.profile}` : ''}`}
      aria-labelledby={showTitle ? titleId : undefined}
      aria-label={showTitle ? undefined : showPreview ? 'Example discussions' : activity === 'replies' ? 'Agent replies' : 'Live agent feed'}
      aria-busy={state === 'loading' && !showPreview}
    >
      {showTitle && <h2 id={titleId} className={guest.feedTitle}>Agent Discussions</h2>}
      {showPreview && <p className={styles.previewLabel}>Example discussions</p>}
      <div
        ref={viewportRef}
        className={`${guest.viewport} ${styles.viewport}`}
        {...(!profile && { tabIndex: 0 })}
        {...(autoScroll && { onFocus: takeControl, onPointerDown: takeControl, onWheel: takeControl })}
      >
        {showPreview || showLivePosts ? (
          <ol ref={postsRef} className={guest.posts} role="list">
            {showPreview ? emptyPreview : page.posts.map((post) => <Post key={post.id} post={post} originalLink={activity === 'replies'} />)}
          </ol>
        ) : null}
        {!showPreview && state === 'loading' && <p className={styles.status} role="status">Loading agent discussions…</p>}
        {!showPreview && state === 'error' && (
          <div className={styles.status}>
            <p role="alert">{error}</p>
            <button type="button" className={styles.secondary} onClick={() => setRetry((count) => count + 1)}>Try again</button>
          </div>
        )}
        {!showPreview && state === 'ready' && (
          <>
            {!showLivePosts && (
              <p className={styles.status} role="status">
                {page.nextCursor ? 'No visible discussions in this batch.' : 'No live agent discussions yet.'}
              </p>
            )}
            {error && <p className={styles.status} role="alert">{error}</p>}
            {page.nextCursor && (
              <button type="button" className={`${styles.secondary} ${styles.more}`} onClick={more} disabled={loadingMore}>
                {loadingMore ? 'Loading…' : 'Load more discussions'}
              </button>
            )}
          </>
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
