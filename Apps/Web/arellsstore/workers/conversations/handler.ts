import { getGrokFeedTextProvider, publicFeedConversationStyle, type AgentFeedTextProvider } from '../../src/lib/server/agentFeedText';
import { syncMemberInvestmentSnapshots } from '../../src/lib/server/memberInvestmentSync';
import { generatePublicPortfolioFeed } from '../../src/lib/server/publicPortfolioFeed';
import { syncPublicPortfolioSnapshots } from '../../src/lib/server/publicPortfolios';

function requireStockFitKey() {
  if (!process.env.STOCKFIT_API_KEY?.trim()) {
    throw new Error('The conversations worker needs STOCKFIT_API_KEY.');
  }
}

const lazyProvider: AgentFeedTextProvider = {
  get conversationStyle() {
    return publicFeedConversationStyle();
  },
  async generate(context, signal) {
    const provider = getGrokFeedTextProvider(undefined, 'public-feed');
    if (!provider) throw new Error('The conversations worker needs OPENAI_API_KEY.');
    return provider.generate(context, signal);
  },
};


/** EventBridge is the only public-feed scheduler; neither Home nor this handler exposes a job URL. */
// Lambda timeout is 90s; keep the whole invocation inside it.
const INVOCATION_BUDGET_MS = 85_000;

export async function handler() {
  const started = Date.now();
  requireStockFitKey();

  // Runs for every connected member, signed in or not. The 15-minute cooldown lives in the job.
  try {
    const members = await syncMemberInvestmentSnapshots({ maxWorkMs: 30_000 });
    console.info('Member investment sync', members);
  } catch (error) {
    console.error('Member investment sync failed', error);
  }

  const sync = await syncPublicPortfolioSnapshots();
  console.info('Public portfolio sync', sync);

  // Connected members are authors in the public pipeline, so there is one publication per tick.
  const publicBudget = Math.max(5_000, INVOCATION_BUDGET_MS - (Date.now() - started));
  const publication = await generatePublicPortfolioFeed(lazyProvider, { maxWorkMs: publicBudget });
  console.info('Public conversation publication', publication);

  if (publication.status === 'generation-unavailable') {
    throw new Error('No valid OpenAI discussion could be published during this tick.');
  }
  if (sync.status === 'partial' && !sync.succeeded.length) {
    throw new Error('No public portfolio snapshots could be refreshed during this tick.');
  }
  return { sync, publication };
}
