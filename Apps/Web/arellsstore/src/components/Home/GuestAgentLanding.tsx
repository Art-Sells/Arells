'use client';

import Image from 'next/image';
import { useState } from 'react';
import GuestLandingCopyright from '../GuestLandingCopyright';
import GuestDiscussionExamples from './GuestDiscussionExamples';
import { LiveAgentFeed } from './LiveAgentFeed';
import SignInPanel from './SignInPanel';
import styles from './GuestAgentLanding.module.css';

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
      <SignInPanel className={styles.signInPanel} />
      <GuestLandingCopyright variant="home" />
    </div>
  );
}
