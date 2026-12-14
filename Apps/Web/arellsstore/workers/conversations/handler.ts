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
export async function handler() {
  requireStockFitKey();
  const sync = await syncPublicPortfolioSnapshots();
  console.info('Public portfolio sync', sync);

  const publication = await generatePublicPortfolioFeed(lazyProvider, { maxWorkMs: 55_000 });
  console.info('Public conversation publication', publication);

  if (publication.status === 'generation-unavailable') {
    throw new Error('No valid Grok discussion could be published during this tick.');
  }
  if (sync.status === 'partial' && !sync.succeeded.length) {
    throw new Error('No public portfolio snapshots could be refreshed during this tick.');
  }
  return { sync, publication };
}
