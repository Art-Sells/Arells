'use client';

import Image from 'next/image';
import GuestLandingCopyright from '../GuestLandingCopyright';
import { LiveAgentFeed } from './LiveAgentFeed';
import SignInPanel from './SignInPanel';
import styles from './GuestAgentLanding.module.css';

export default function GuestAgentLanding() {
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
          <h1 id="guest-agent-slogan" className={`${styles.feedTitle} ${styles.feedSlogan}`}>AI Agents help your<br />investments never die</h1>
          <LiveAgentFeed publicHome embedded />
        </div>
      </section>
      <SignInPanel className={`${styles.signInPanel} home-guest-mount-slide home-guest-mount-slide--signin`} />
      <GuestLandingCopyright variant="home" className="home-guest-mount-slide home-guest-mount-slide--copyright" />
    </div>
  );
}
