import { createHash } from 'node:crypto';
import { hostname } from 'node:os';

/** Active feed reads and writes in development use a checkout-specific namespace. */
export function publicPortfolioStoragePrefix(root: 'public-agents' | 'public-agent-feed' | 'human-agent-feed', scope: 'active' | 'published' = 'active') {
  const base = `ACF/${root}/v1/`;
  if (scope === 'published' || process.env.NODE_ENV !== 'development') return base;
  const checkout = createHash('sha256').update(`${hostname()}\0${process.cwd()}`).digest('hex').slice(0, 20);
  return `${base}development/${checkout}/`;
}
