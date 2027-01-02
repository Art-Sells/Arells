'use client';

import { useEffect, useState, type ReactNode } from 'react';
import { useUser } from '../context/UserContext';
import { useGuestPreview } from '../hooks/useGuestPreview';
import GuestAgentLanding from './Home/GuestAgentLanding';
import SignedInHome from './Home/SignedInHome';

const Index = ({ featuredConversation }: { featuredConversation?: ReactNode }) => {
  const { email, authSessionLoading } = useUser();
  const guestPreview = useGuestPreview();
  const showGuestLanding =
    guestPreview || (!authSessionLoading && !email);
  const showSignedInHome = !guestPreview && !!email;

  // Home should always own/reset the global background so asset-page tint never bleeds into `/`.
  // Home itself uses the off-black base (body:has(#overlayy) in Home.css); this is the color the next page starts with.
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
      {showSignedInHome ? <SignedInHome key={email} slideIn={homeSlideIn} featuredConversation={featuredConversation} /> : null}

      {showGuestLanding ? <GuestAgentLanding featuredConversation={featuredConversation} /> : null}
    </>
  );
};

export default Index;
