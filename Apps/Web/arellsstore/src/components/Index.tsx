'use client';

import { useEffect, useState } from 'react';
import { useUser } from '../context/UserContext';
import { useGuestPreview } from '../hooks/useGuestPreview';
import HomeAboutMountLoader from './HomeAboutMountLoader';
import GuestAgentLanding from './Home/GuestAgentLanding';
import SignedInHome, { resetConnectionPrompt } from './Home/SignedInHome';
import { useHomePullToRefresh } from './Home/useHomePullToRefresh';

const Index = () => {
  useHomePullToRefresh();
  const { email, authSessionLoading } = useUser();
  const guestPreview = useGuestPreview();
  const showGuestLanding =
    guestPreview || (!authSessionLoading && !email);
  const showSignedInHome = !guestPreview && !!email;

  useEffect(() => {
    if (!authSessionLoading && !email) resetConnectionPrompt();
  }, [authSessionLoading, email]);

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
      {!guestPreview && (authSessionLoading || showSignedInHome) ? <HomeAboutMountLoader /> : null}

      {showSignedInHome ? <SignedInHome key={email} slideIn={homeSlideIn} /> : null}

      {showGuestLanding ? <GuestAgentLanding /> : null}
    </>
  );
};

export default Index;
