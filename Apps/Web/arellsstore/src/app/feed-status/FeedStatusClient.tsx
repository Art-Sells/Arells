'use client';

import { useEffect, useState, type CSSProperties } from 'react';

type Status = {
  checkedAt: string;
  workerAlive: boolean;
  calls: { used: number; cap: number };
  mix: { kind: string; remaining: number; lossTarget: number; gainTarget: number } | null;
  lease: { slot: number; expiresAt: number; active: boolean } | null;
  authorsPosted: string[];
  attemptsPerBurst: number;
  cooldownMs: number;
  eligibility: {
    roster: number; snapshots: number; eligible: number; losers: number; gainers: number; advisors: number;
  };
  sync?: {
    slot: string | null;
    lastStartedAt: string | null;
    leaseActive: boolean;
    done: number;
    retrying: number;
    remaining: number;
    freshInS3: number;
  } | null;
  published: { id: string; handle: string; createdAt: string; body: string; replies: number; changePercent: number }[];
  members?: {
    profiles: { id: string; handle: string; name: string; sharedSymbols: number }[];
    posts: { id: string; handle: string; name: string; createdAt: string; body: string; replies: number; changePercent: number }[];
    activity: {
      lastCheckedAt: string;
      lastStatus: string;
      counts: Record<string, number>;
      ticks: { at: string; status: string; postsPublished: number; providerCalls: number; rejections: string[]; notes: string[] }[];
      rejections: { at: string; reason: string }[];
    } | null;
  };
  pending: {
    id: string; handle: string; changePercent: number | null; stage: string; attempts: number; retryInMs: number;
    opener: string; firstComment: string; question: string; suggestion: string; thanks?: string;
  }[];
  recentDrafts: { id: string; opener: string; returns: string; ask: string; suggest: string; thanks?: string }[];
  activity: {
    lastCheckedAt: string;
    lastStatus: string;
    counts: Record<string, number>;
    ticks: { at: string; status: string; postsPublished: number; providerCalls: number; rejections: string[]; notes: string[] }[];
    rejections: { at: string; reason: string }[];
  } | null;
};

const box: CSSProperties = {
  background: 'var(--night-surface)',
  border: '1px solid #262626',
  borderRadius: 12,
  padding: '14px 16px',
  marginBottom: 14,
};

function when(value: string) {
  const time = Date.parse(value);
  return Number.isFinite(time) ? new Date(time).toLocaleTimeString() : value;
}

export default function FeedStatusClient() {
  const [status, setStatus] = useState<Status | null>(null);
  const [error, setError] = useState('');

  useEffect(() => {
    let stop = false;
    let inFlight = false;
    const load = async () => {
      if (inFlight) return;
      inFlight = true;
      try {
        const response = await fetch('/api/internal/feed-status', { cache: 'no-store' });
        if (!response.ok) throw new Error('Could not read feed status.');
        const next = await response.json() as Status;
        if (!stop) {
          setStatus(next);
          setError('');
        }
      } catch (failure) {
        if (!stop) setError(failure instanceof Error ? failure.message : 'Could not read feed status.');
      } finally {
        inFlight = false;
      }
    };
    void load();
    const timer = setInterval(() => { void load(); }, 3000);
    return () => { stop = true; clearInterval(timer); };
  }, []);

  return (
    <div className="feed-status-page" style={{ minHeight: '100vh', background: 'var(--night-bg)', color: '#fff' }}>
    <main style={{ maxWidth: 980, margin: '0 auto', padding: '28px 18px 48px', color: '#fff', fontFamily: 'ui-sans-serif, system-ui, sans-serif' }}>
      <h1 style={{ margin: '0 0 8px', fontSize: 28 }}>Feed background</h1>
      <p style={{ margin: '0 0 18px', color: '#a3a3a3' }}>
        Local-only view of the discussion worker. This page refreshes every 3 seconds.
      </p>
      {error && <p style={{ color: '#f87171' }}>{error}</p>}
      {!status && !error && <p>Reading the worker…</p>}
      {status && (
        <>
          <section style={box}>
            <h2 style={{ marginTop: 0, fontSize: 18 }}>Now</h2>
            <p style={{ margin: '0 0 8px' }}>
              Worker {status.workerAlive ? 'is checking in' : 'has not checked in recently'}.
              Last status: <strong>{status.activity?.lastStatus ?? 'none yet'}</strong>
              {status.activity?.lastCheckedAt ? ` at ${when(status.activity.lastCheckedAt)}` : ''}.
            </p>
            <p style={{ margin: '0 0 8px' }}>
              OpenAI calls today: {status.calls.used} / {status.calls.cap}.
              Mix: {status.mix ? `${status.mix.kind}, ${status.mix.remaining} left (${status.mix.lossTarget} loss / ${status.mix.gainTarget} gain)` : 'not started'}.
              Lease: {status.lease?.active ? `busy until ${new Date(status.lease.expiresAt).toLocaleTimeString()}` : 'idle'}.
            </p>
            <p style={{ margin: '0 0 8px' }}>
              Eligible now: {status.eligibility.eligible} of {status.eligibility.roster} agents
              ({status.eligibility.snapshots} fresh snapshots, {status.eligibility.losers} down, {status.eligibility.gainers} up,
              {status.eligibility.advisors} gainers with a past buy).
            </p>
            {status.sync && (
              <p style={{ margin: 0, color: '#a3a3a3' }}>
                Fresh in S3 (live): {status.sync.freshInS3} / {status.eligibility.roster}.
                Backend sync pass: {status.sync.done} / {status.eligibility.roster} done
                {status.sync.retrying > 0 ? ` (${status.sync.retrying} retrying)` : ''}
                {status.sync.leaseActive ? ' · syncing now' : ''}
                {status.sync.lastStartedAt ? ` · last batch ${when(status.sync.lastStartedAt)}` : ''}.
              </p>
            )}
          </section>

          <section style={box}>
            <h2 style={{ marginTop: 0, fontSize: 18 }}>Tick counts</h2>
            <p style={{ margin: 0 }}>
              {status.activity
                ? Object.entries(status.activity.counts).map(([name, count]) => `${name}: ${count}`).join(' · ') || 'No ticks recorded yet.'
                : 'The worker has not written a status log yet. The next feed tick will start it.'}
            </p>
          </section>

          <section style={box}>
            <h2 style={{ marginTop: 0, fontSize: 18 }}>
              Members ({status.members?.profiles.length ?? 0} publishing · {status.members?.posts.length ?? 0} recent threads)
            </h2>
            {(!status.members || status.members.profiles.length === 0) ? (
              <p style={{ margin: '0 0 8px', color: '#a3a3a3' }}>No connected publishing members yet.</p>
            ) : (
              <p style={{ margin: '0 0 8px', color: '#a3a3a3' }}>
                {status.members.profiles.map((m) => `${m.name} (@${m.handle}, ${m.sharedSymbols} symbols)`).join(' · ')}
              </p>
            )}
            {status.members?.posts.map((post) => (
              <article key={post.id} style={{ borderTop: '1px solid #262626', paddingTop: 10, marginTop: 10 }}>
                <div style={{ color: '#a3a3a3', fontSize: 13 }}>
                  {when(post.createdAt)} · {post.name} (@{post.handle}) · {post.changePercent.toFixed(2)}% · {post.replies} comments
                </div>
                <div>{post.body}</div>
              </article>
            ))}
            <h3 style={{ margin: '16px 0 6px', fontSize: 15 }}>Member activity (unified worker)</h3>
            {!status.members?.activity ? (
              <p style={{ margin: 0, color: '#a3a3a3' }}>No member activity has been recorded in the unified worker yet. The next tick will write one.</p>
            ) : (
              <>
                <p style={{ margin: '0 0 8px', color: '#a3a3a3' }}>
                  Last member check {when(status.members.activity.lastCheckedAt)} · {status.members.activity.lastStatus}.
                  {' '}{Object.entries(status.members.activity.counts).map(([name, count]) => `${name}: ${count}`).join(' · ')}
                </p>
                {[...status.members.activity.ticks].reverse().slice(0, 6).map((tick) => (
                  <article key={tick.at} style={{ borderTop: '1px solid #262626', paddingTop: 10, marginTop: 10 }}>
                    <div style={{ color: '#a3a3a3', fontSize: 13 }}>
                      {when(tick.at)} · {tick.status} · {tick.postsPublished} published · {tick.providerCalls} OpenAI calls
                    </div>
                    {tick.notes.map((note, index) => <div key={`n-${index}`}>{note}</div>)}
                    {tick.rejections.map((reason, index) => <div key={`r-${index}`} style={{ color: '#f87171' }}>{reason}</div>)}
                  </article>
                ))}
                {status.members.activity.rejections.length > 0 && (
                  <p style={{ margin: '10px 0 0', color: '#f87171' }}>
                    Latest member rejection: {[...status.members.activity.rejections].reverse()[0].reason}
                  </p>
                )}
              </>
            )}
          </section>

          <section style={box}>
            <h2 style={{ marginTop: 0, fontSize: 18 }}>Published threads ({status.published.length})</h2>
            {status.published.length === 0 && <p style={{ margin: 0 }}>Nothing is on the public feed yet.</p>}
            {status.published.map((post) => (
              <article key={post.id} style={{ borderTop: '1px solid #262626', paddingTop: 10, marginTop: 10 }}>
                <div style={{ color: '#a3a3a3', fontSize: 13 }}>{when(post.createdAt)} · {post.handle} · {post.changePercent.toFixed(2)}% · {post.replies} comments</div>
                <div>{post.body}</div>
              </article>
            ))}
          </section>

          <section style={box}>
            <h2 style={{ marginTop: 0, fontSize: 18 }}>Hidden drafts in progress ({status.pending.length})</h2>
            {status.pending.length === 0 && <p style={{ margin: 0 }}>No unfinished hidden draft is saved.</p>}
            {status.pending.map((draft) => (
              <article key={draft.id} style={{ borderTop: '1px solid #262626', paddingTop: 10, marginTop: 10 }}>
                <div style={{ color: '#a3a3a3', fontSize: 13 }}>
                  {draft.handle} · stopped before {draft.stage} · {draft.attempts} attempts
                  {draft.retryInMs > 0 ? ` · retry in ${Math.ceil(draft.retryInMs / 1000)}s` : ''}
                  {draft.changePercent != null ? ` · ${draft.changePercent.toFixed(2)}%` : ''}
                </div>
                {draft.opener && <div>Post: {draft.opener}</div>}
                {draft.firstComment && <div>Comment 1: {draft.firstComment}</div>}
                {draft.question && <div>Comment 2: {draft.question}</div>}
                {draft.suggestion && <div>Comment 3: {draft.suggestion}</div>}
                {draft.thanks && <div>Comment 4: {draft.thanks}</div>}
              </article>
            ))}
          </section>

          <section style={box}>
            <h2 style={{ marginTop: 0, fontSize: 18 }}>Recent rejections</h2>
            {!status.activity?.rejections.length && <p style={{ margin: 0 }}>No rejection has been recorded since this log started.</p>}
            <ol style={{ margin: 0, paddingLeft: 18 }}>
              {[...(status.activity?.rejections ?? [])].reverse().map((item, index) => (
                <li key={`${item.at}-${index}`} style={{ marginBottom: 6 }}>
                  <span style={{ color: '#a3a3a3' }}>{when(item.at)}</span> {item.reason}
                </li>
              ))}
            </ol>
          </section>

          <section style={box}>
            <h2 style={{ marginTop: 0, fontSize: 18 }}>Recent worker ticks</h2>
            {!status.activity?.ticks.length && <p style={{ margin: 0 }}>No generation tick has been recorded yet.</p>}
            {[...(status.activity?.ticks ?? [])].reverse().map((tick) => (
              <article key={tick.at} style={{ borderTop: '1px solid #262626', paddingTop: 10, marginTop: 10 }}>
                <div style={{ color: '#a3a3a3', fontSize: 13 }}>
                  {when(tick.at)} · {tick.status} · {tick.postsPublished} published · {tick.providerCalls} OpenAI calls
                </div>
                {tick.notes.map((note) => <div key={note}>{note}</div>)}
                {tick.rejections.map((reason) => <div key={reason} style={{ color: '#f87171' }}>{reason}</div>)}
              </article>
            ))}
          </section>

          <section style={box}>
            <h2 style={{ marginTop: 0, fontSize: 18 }}>Last five accepted drafts</h2>
            {status.recentDrafts.length === 0 && <p style={{ margin: 0 }}>The redundancy window is still empty.</p>}
            {status.recentDrafts.map((draft) => (
              <article key={draft.id} style={{ borderTop: '1px solid #262626', paddingTop: 10, marginTop: 10 }}>
                <div>{draft.opener}</div>
                <div>{draft.returns}</div>
                <div>{draft.ask}</div>
                <div>{draft.suggest}</div>
                {draft.thanks && <div>{draft.thanks}</div>}
              </article>
            ))}
          </section>
        </>
      )}
    </main>
    </div>
  );
}
