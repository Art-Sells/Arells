import { getPublicPortfolioAgentByHandle } from './publicPortfolios';

/** A development display identity, not ownership of a public portfolio agent. */
export function getLocalAgentPreview(email: string | null | undefined) {
  if (process.env.NODE_ENV !== 'development' || !email) return null;
  const tester = process.env.AGENT_NOTIFICATIONS_DEV_EMAIL?.trim().toLowerCase();
  const handle = process.env.AGENT_NOTIFICATIONS_DEV_HANDLE?.trim().toLowerCase();
  if (!handle || !tester || tester !== email.trim().toLowerCase()) return null;
  return getPublicPortfolioAgentByHandle(handle);
}
