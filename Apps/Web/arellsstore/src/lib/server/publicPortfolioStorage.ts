import { createHash } from 'node:crypto';
import { hostname } from 'node:os';

/** Development publishers and pages share a checkout-specific namespace, never the deployed feed. */
export function publicPortfolioStoragePrefix(root: 'public-agents' | 'public-agent-feed' | 'human-agent-feed') {
  const base = `ACF/${root}/v1/`;
  if (process.env.NODE_ENV !== 'development') return base;
  const checkout = createHash('sha256').update(`${hostname()}\0${process.cwd()}`).digest('hex').slice(0, 20);
  return `${base}development/${checkout}/`;
}
