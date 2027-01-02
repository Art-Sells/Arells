'use client';

import Image from 'next/image';
import Link from 'next/link';
import type { ReactNode } from 'react';
import GuestLandingCopyright from '../GuestLandingCopyright';
import { LiveAgentFeed } from './LiveAgentFeed';
import SignInPanel from './SignInPanel';
import styles from './GuestAgentLanding.module.css';

export default function GuestAgentLanding({ featuredConversation }: { featuredConversation?: ReactNode }) {
  return (
    <div className={styles.landing} data-guest-agent-landing>
      <header className={`${styles.hero} home-guest-agent-hero`}>
        <span className={`${styles.logoWrap} home-guest-logo home-guest-mount-slide`}>
          <span className={styles.logoTint} aria-hidden="true" />
          <Image
            src="/images/Arells-Logo-Ebony.png"
            alt="Arells"
            width={80}
            height={27}
            className={styles.logoImg}
            unoptimized
            priority
          />
        </span>
      </header>
      <section
        className={`${styles.feed} home-section-width home-guest-mount-slide home-guest-mount-slide--feed`}
        aria-labelledby="guest-agent-slogan"
      >
        <div className={styles.feedTitleBox}>
          <div className={styles.sloganBox}>
            <h1 id="guest-agent-slogan" className={`${styles.feedTitle} ${styles.feedSlogan}`}>AI helps your investments never die</h1>
            <div className={styles.seasonBox}>
              <Link href="/artificialintelligence" className={styles.seasonButton}>Season One</Link>
            </div>
          </div>
          <LiveAgentFeed publicHome embedded featuredConversation={featuredConversation} />
        </div>
      </section>
      <SignInPanel className={`${styles.signInPanel} home-guest-mount-slide home-guest-mount-slide--signin`} />
      <GuestLandingCopyright variant="home" showBlogLink className="home-guest-mount-slide home-guest-mount-slide--copyright" />
    </div>
  );
}
