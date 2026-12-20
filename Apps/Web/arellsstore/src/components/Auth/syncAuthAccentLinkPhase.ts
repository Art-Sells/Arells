function cssKeyframeName(a: Animation): string {
  return (a as CSSAnimation).animationName ?? '';
}

/** Keyframed link color (authForgotLinkAccentCycle) must match :root’s myInvAccentCycle after SPA navigations. */
export function syncAuthAccentLinkPhase(linkEl: HTMLElement) {
  const rootCycle = document.documentElement
    .getAnimations?.()
    .find((a) => cssKeyframeName(a) === 'myInvAccentCycle');
  const linkCycle = linkEl.getAnimations?.().find((a) => cssKeyframeName(a) === 'authForgotLinkAccentCycle');
  if (!rootCycle || !linkCycle) return;
  const t = rootCycle.currentTime;
  if (t == null) return;
  try {
    linkCycle.currentTime = t;
  } catch {
    /* ignore */
  }
}
