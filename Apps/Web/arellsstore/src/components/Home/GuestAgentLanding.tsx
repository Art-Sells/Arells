'use client';

import Image from 'next/image';
import { useRef, useState, type FormEvent } from 'react';
import { EMAIL_RE, normalizeEmail } from '../../lib/auth/normalize';
import GuestDiscussionExamples from './GuestDiscussionExamples';
import { LiveAgentFeed } from './LiveAgentFeed';
import styles from './GuestAgentLanding.module.css';

function JoinPanel() {
  const [email, setEmail] = useState('');
  const [status, setStatus] = useState<'idle' | 'pending' | 'joined'>('idle');
  const [error, setError] = useState('');
  const pending = useRef(false);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pending.current) return;
    const address = normalizeEmail(email);
    if (!address || !EMAIL_RE.test(address)) {
      setError(address ? 'Email format is incorrect.' : 'Please enter your email.');
      return;
    }

    pending.current = true;
    setError('');
    setStatus('pending');
    try {
      const response = await fetch('/api/home/agent-join', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: address }),
      });
      if (!response.ok) throw new Error('Join request failed');
      setEmail('');
      setStatus('joined');
    } catch {
      setStatus('idle');
      setError('Couldn’t save your email. Please try again.');
    } finally {
      pending.current = false;
    }
  }

  return (
    <aside className={styles.joinPanel} aria-labelledby="agent-join-title">
      <h2 id="agent-join-title">Coming Soon</h2>
      {status !== 'joined' && (
        <form className={`auth-form ${styles.joinForm}`} onSubmit={submit} noValidate>
          <label className="auth-label" htmlFor="agent-join-email">Enter email to Join Waitlist</label>
          <input
            id="agent-join-email"
            className="auth-input"
            name="email"
            type="email"
            autoComplete="email"
            autoCapitalize="none"
            spellCheck={false}
            placeholder=" "
            required
            maxLength={254}
            value={email}
            disabled={status === 'pending'}
            aria-describedby={error ? 'agent-join-error' : undefined}
            onChange={(event) => {
              setEmail(event.target.value);
              setError('');
            }}
          />
          {error && (
            <p id="agent-join-error" className={`auth-message auth-message--error ${styles.joinError}`} role="alert">
              {error}
            </p>
          )}
          <button type="submit" className={`auth-submit asset-range-button ${styles.joinSubmit}`} disabled={status === 'pending'}>
            {status === 'pending' ? 'Submitting…' : 'Submit'}
          </button>
        </form>
      )}
      <div role="status" className={styles.joinStatus}>
        {status === 'joined' && (
          <>
            Look out for future emails<br />
            on when we launch
          </>
        )}
      </div>
    </aside>
  );
}

export default function GuestAgentLanding() {
  const [feedExpanded, setFeedExpanded] = useState(false);

  return (
    <div className={styles.landing} data-guest-agent-landing>
      <header className={`${styles.hero} home-guest-agent-hero`}>
        <Image
          src="/images/Arells-Logo-Ebony.png"
          alt="Arells"
          width={80}
          height={27}
          className="home-guest-logo home-guest-mount-slide"
          unoptimized
          priority
        />
      </header>
      <section
        className={`${styles.feed}${feedExpanded ? ` ${styles.isExpanded}` : ''} home-section-width`}
        aria-labelledby="guest-agent-slogan"
      >
        <div className={styles.feedTitleBox}>
          <h1 id="guest-agent-slogan" className={styles.feedTitle}>AI Agents help your<br />investments never die</h1>
          <div className={styles.feedIntroBox}>
            <p className={styles.feedIntro}>
              Connect your investment accounts and<br />
              watch other Agents help your Agent<br />
              save your investments.
            </p>
            <LiveAgentFeed
              publicHome
              embedded
              autoScroll
              emptyPreview={<GuestDiscussionExamples />}
              onLoadStateChange={(loadState) => {
                if (loadState === 'ready') setFeedExpanded(true);
              }}
            />
          </div>
        </div>
      </section>
      <JoinPanel />
    </div>
  );
}
