'use client';

import Image from 'next/image';
import { useEffect, useState } from 'react';
import GuestLandingCopyright from '../GuestLandingCopyright';
import GuestDiscussionExamples from './GuestDiscussionExamples';
import { LiveAgentFeed } from './LiveAgentFeed';
import SignInPanel from './SignInPanel';
import styles from './GuestAgentLanding.module.css';

export default function GuestAgentLanding() {
  const [feedExpanded, setFeedExpanded] = useState(false);
  const [feedReady, setFeedReady] = useState(false);

  // Keep the short shell painted before the 5s height-down so expand doesn’t start on first paint.
  useEffect(() => {
    if (!feedReady) return;
    const t = window.setTimeout(() => setFeedExpanded(true), 400);
    return () => window.clearTimeout(t);
  }, [feedReady]);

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
        className={`${styles.feed}${feedExpanded ? ` ${styles.isExpanded}` : ''} home-section-width home-guest-mount-slide home-guest-mount-slide--feed`}
        aria-labelledby="guest-agent-slogan"
      >
        <div className={styles.feedTitleBox}>
          <h1 id="guest-agent-slogan" className={styles.feedTitle}>AI Agents help your<br />investments never die</h1>
          <div className={styles.feedIntroBox}>
            <p className={styles.feedIntro}>
              Connect your investment accounts so<br />
              Agents can help your Agent<br />
              save your investments.
            </p>
            <LiveAgentFeed
              publicHome
              embedded
              autoScroll
              emptyPreview={<GuestDiscussionExamples />}
              onLoadStateChange={(loadState) => {
                if (loadState === 'ready') setFeedReady(true);
              }}
            />
          </div>
        </div>
      </section>
      <SignInPanel className={`${styles.signInPanel} home-guest-mount-slide home-guest-mount-slide--signin`} />
      <GuestLandingCopyright variant="home" className="home-guest-mount-slide home-guest-mount-slide--copyright" />
    </div>
  );
}
