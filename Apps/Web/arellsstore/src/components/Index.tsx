'use client';

import { useEffect, useState } from 'react';
import { useUser } from '../context/UserContext';
import { useGuestPreview } from '../hooks/useGuestPreview';
import GuestAgentLanding from './Home/GuestAgentLanding';
import pullStyles from './Home/HomePullToRefresh.module.css';
import SignedInHome from './Home/SignedInHome';
import { useHomePullToRefresh } from './Home/useHomePullToRefresh';

const Index = () => {
  const { pullOffset = 0, refreshing = false } = useHomePullToRefresh() ?? {};
  const pullProgress = Math.min(1, pullOffset / 60);
  const { email, authSessionLoading } = useUser();
  const guestPreview = useGuestPreview();
  const showGuestLanding =
    guestPreview || (!authSessionLoading && !email);
  const showSignedInHome = !guestPreview && !!email;

  // Home should always own/reset the global background so asset-page tint never bleeds into `/`.
  useEffect(() => {
    if (typeof document === 'undefined') return;
    const bg = 'var(--page-accent-tint)';
    document.documentElement.style.setProperty('--app-bg', bg);
    document.body.style.setProperty('--app-bg', bg);
    document.documentElement.style.backgroundColor = bg;
    document.body.style.backgroundColor = bg;
  }, []);

  const [homeSlideIn, setHomeSlideIn] = useState(false);
  useEffect(() => {
    if (!showSignedInHome) {
      setHomeSlideIn(false);
      return;
    }
    const t = window.setTimeout(() => setHomeSlideIn(true), 50);
    return () => window.clearTimeout(t);
  }, [showSignedInHome]);

  return (
    <>
      <div
        className={`${pullStyles.pullSlot}${pullOffset > 0 && !refreshing ? ` ${pullStyles.pullSlotDragging}` : ''}`}
        style={{ height: pullOffset }}
        aria-hidden="true"
        data-home-pull-refresh={refreshing ? 'refreshing' : pullOffset > 0 ? 'pulling' : 'idle'}
      >
        {pullOffset > 0 || refreshing ? (
          <span
            className={pullStyles.pullIconWrap}
            style={{
              opacity: refreshing ? 1 : Math.max(0.25, pullProgress),
              transform: `scale(${refreshing ? 1 : 0.72 + pullProgress * 0.28})`,
            }}
          >
            <span
              className={`${pullStyles.pullIconTint}${refreshing ? ` ${pullStyles.pullIconRefreshing}` : ''}`}
            />
          </span>
        ) : null}
      </div>

      {showSignedInHome ? <SignedInHome key={email} slideIn={homeSlideIn} /> : null}

      {showGuestLanding ? <GuestAgentLanding /> : null}
    </>
  );
};

export default Index;
