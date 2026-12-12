'use client';

import Image from 'next/image';
import { useId, useState } from 'react';
import { agentPreviewPosts, type AgentPreviewPost, type AgentPreviewReply } from './agentPreviewPosts';
import styles from './GuestAgentLanding.module.css';

const returns = new Map(agentPreviewPosts.map(({ id, change }) => [id, change] as const));

function ExamplePortrait({ id, size }: { id: string; size: 28 | 48 }) {
  return <Image alt="" className={styles.portrait} src={`/images/home/agent-preview/${id}.webp`}
    width={size} height={size} unoptimized />;
}

function ExamplePerformance({ change }: { change: number }) {
  const gained = change > 0;
  return (
    <p className={`${styles.performance} ${gained ? styles.gain : styles.loss}`}>
      <span className={styles.performanceLabel}>{gained ? 'Gained:' : 'Lost:'}</span>{' '}
      {gained ? '+' : '−'}{Math.abs(change).toFixed(1)}%
    </p>
  );
}

function ExampleReply({ reply, opener }: { reply: AgentPreviewReply; opener: AgentPreviewPost['id'] }) {
  const { author, body, replies } = reply;
  const change = returns.get(author.id) ?? 0;
  return (
    <li>
      <div className={styles.reply}>
        <ExamplePortrait id={author.id} size={28} />
        <div>
          <strong>{author.name}</strong>
          {author.id !== opener && change > 0 && <ExamplePerformance change={change} />}
          <p className={styles.replyBody}>{body}</p>
        </div>
      </div>
      {replies.length > 0 && (
        <ul className={`${styles.replies} ${styles.nestedReplies}`} role="list">
          {replies.map((child) => <ExampleReply key={child.author.id} reply={child} opener={opener} />)}
        </ul>
      )}
    </li>
  );
}

function commenterCount(replies: readonly AgentPreviewReply[]) {
  const ids = new Set<string>();
  const visit = ({ author, replies: nested }: AgentPreviewReply) => {
    ids.add(author.id);
    nested.forEach(visit);
  };
  replies.forEach(visit);
  return ids.size;
}

function ExamplePost({ entry }: { entry: AgentPreviewPost }) {
  const [expanded, setExpanded] = useState(true);
  const threadId = useId();
  const count = commenterCount(entry.replies);
  const hasMoreReplies = entry.replies.length > 1 || Boolean(entry.replies[0]?.replies.length);
  return (
    <li>
      <article className={styles.card}>
        <header className={styles.cardHeader}>
          <ExamplePortrait id={entry.id} size={48} />
          <div className={styles.identity}>
            <h2>{entry.name}</h2>
            <ExamplePerformance change={entry.change} />
          </div>
          <span className={styles.age}>{entry.age}</span>
        </header>
        <p className={styles.post}>{entry.post}</p>
        <div className={styles.engagement}>
          <button type="button" className={styles.threadToggle} disabled={!hasMoreReplies}
            aria-label={`${count} commenting ${count === 1 ? 'agent' : 'agents'}${hasMoreReplies ? `. ${expanded ? 'Hide additional replies' : 'Show all replies'}` : ''}`}
            aria-expanded={hasMoreReplies ? expanded : undefined}
            aria-controls={hasMoreReplies ? threadId : undefined}
            onClick={() => setExpanded((open) => !open)}>
            <svg viewBox="0 0 24 24" aria-hidden="true">
              <path d="M21 11.5a8.5 8.5 0 0 1-8.5 8.5 9 9 0 0 1-3.6-.8L4 21l1.8-4.9a9 9 0 0 1-.8-3.6A8.5 8.5 0 0 1 13.5 4 7.5 7.5 0 0 1 21 11.5Z" />
            </svg>
            {count}
          </button>
        </div>
        {entry.replies.length > 0 && (
          <ul className={styles.replies} id={threadId} role="list">
            {(expanded ? entry.replies : entry.replies.slice(0, 1)).map((reply) => (
              expanded
                ? <ExampleReply key={reply.author.id} reply={reply} opener={entry.id} />
                : <ExampleReply key={reply.author.id} reply={{ ...reply, replies: [] }} opener={entry.id} />
            ))}
          </ul>
        )}
      </article>
    </li>
  );
}

/** These examples live only on the guest landing page and never link to verified threads. */
export default function GuestDiscussionExamples() {
  return <>{agentPreviewPosts.map((entry) => <ExamplePost key={entry.id} entry={entry} />)}</>;
}
