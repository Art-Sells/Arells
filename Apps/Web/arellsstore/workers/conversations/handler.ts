import { generateAgentFeed } from '../../src/lib/server/agentConversations';
import { getGrokFeedTextProvider, type AgentFeedTextProvider } from '../../src/lib/server/agentFeedText';
import { generatePublicPortfolioFeed } from '../../src/lib/server/publicPortfolioFeed';
import { syncPublicPortfolioSnapshots } from '../../src/lib/server/publicPortfolios';

function requireStockFitKey() {
  if (!process.env.STOCKFIT_API_KEY?.trim()) {
    throw new Error('The conversations worker needs STOCKFIT_API_KEY.');
  }
}

const lazyProvider: AgentFeedTextProvider = {
  async generate(context, signal) {
    const provider = getGrokFeedTextProvider(undefined, 'public-feed');
    if (!provider) throw new Error('The conversations worker needs GROK_API_KEY.');
    return provider.generate(context, signal);
  },
};

/** EventBridge is the only public-feed scheduler; neither Home nor this handler exposes a job URL. */
// Lambda timeout is 90s; keep the whole invocation inside it.
const INVOCATION_BUDGET_MS = 85_000;

export async function handler() {
  const started = Date.now();
  requireStockFitKey();
  const sync = await syncPublicPortfolioSnapshots();
  console.info('Public portfolio sync', sync);

  // Connected members post first on every tick. A member failure must not block public discussions.
  const members = await generateAgentFeed(lazyProvider).catch((error: unknown) => {
    console.error('Member conversation publication failed', error);
    return null;
  });
  console.info('Member conversation publication', members);

  const publicBudget = Math.max(5_000, INVOCATION_BUDGET_MS - (Date.now() - started));
  const publication = await generatePublicPortfolioFeed(lazyProvider, { maxWorkMs: publicBudget });
  console.info('Public conversation publication', publication);

  if (publication.status === 'generation-unavailable') {
    throw new Error('No valid Grok discussion could be published during this tick.');
  }
  if (sync.status === 'partial' && !sync.succeeded.length) {
    throw new Error('No public portfolio snapshots could be refreshed during this tick.');
  }
  return { sync, publication };
}
