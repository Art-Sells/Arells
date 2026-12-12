/**
 * Email verified success screen.
 * Edit this file to change wording (styling is in Home.css: `.auth-verified-welcome*`).
 */
export const emailVerifiedWelcomeCopy = {
  headline: 'Welcome',
  message: 'You are now part of a mission to ensure your investments never die.',
  ctaLine: 'view Agents to continue',
  ctaLabel: 'view agents',
} as const;

/** Shared Phase One mission copy (My Investments). */
export const emailVerifiedWelcomePhaseCopy = {
  missionPhaseIntroLines: {
    line1: 'We are currently in',
    line2: 'Phase One',
    line3: 'of our mission.',
  },
  /** ≥750px My Investments intro (single line). */
  missionPhaseIntroDesktop: 'We are currently in Phase One of our mission.',
  bitcoinAlienRaceButton: {
    label: 'The Bitcoin Alien Race',
    href: '/bitcoin',
  },
  /** Nested Phase One detail — verified stacked lines. */
  verifiedPhaseOneDetail: {
    title: 'Phase One:',
    lines: [
      'Entertain and educate',
      'you on how we plan',
      'to achieve our mission',
      'by releasing',
      'Episodic Content',
      'based on each asset',
      'starting with',
    ] as const,
    accentLines: ['Episodic Content'] as const,
  },
  /** ≥750px My Investments Phase One body (fewer line breaks). */
  myInvPhaseOneDetailDesktop: {
    title: 'Phase One:',
    lines: [
      'Entertain and educate you on how we plan to achieve our mission by releasing',
      'Episodic Content based on each asset starting with',
    ] as const,
    accentPhrases: ['Episodic Content'] as const,
  },
  /** &lt;750px My Investments Phase One body. */
  myInvPhaseOneDetailMobile: {
    title: 'Phase One:',
    lines: [
      'Entertain and educate',
      'you on how we plan',
      'to achieve our mission',
      'by releasing',
      'Episodic Content',
      'based on each asset',
      'starting with',
    ] as const,
    accentLines: ['Episodic Content'] as const,
  },
} as const;
