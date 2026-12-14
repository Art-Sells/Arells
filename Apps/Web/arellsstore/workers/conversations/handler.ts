import SecretsManager from 'aws-sdk/clients/secretsmanager';
import { getGrokFeedTextProvider, type AgentFeedTextProvider } from '../../src/lib/server/agentFeedText';
import { generatePublicPortfolioFeed } from '../../src/lib/server/publicPortfolioFeed';
import { syncPublicPortfolioSnapshots } from '../../src/lib/server/publicPortfolios';

const SECRET_TTL_MS = 5 * 60_000;
let cached: { provider: AgentFeedTextProvider; expiresAt: number } | undefined;
let stockFitExpiresAt = 0;
let secrets: SecretsManager | undefined;

async function readSecret(secretId: string, signal: AbortSignal): Promise<string> {
  const deadline = AbortSignal.any([signal, AbortSignal.timeout(3_000)]);
  deadline.throwIfAborted();
  const request = (secrets ??= new SecretsManager()).getSecretValue({ SecretId: secretId });
  const abort = () => request.abort();
  deadline.addEventListener('abort', abort, { once: true });
  try {
    return (await request.promise()).SecretString?.trim() ?? '';
  } catch {
    throw new Error(`The conversations worker could not read secret ${secretId}.`);
  } finally {
    deadline.removeEventListener('abort', abort);
  }
}

function apiKeyFromSecret(value: string, label: string): string {
  let token = value;
  if (token.startsWith('{')) {
    try {
      const { apiKey } = JSON.parse(token) as { apiKey?: unknown };
      token = typeof apiKey === 'string' ? apiKey.trim() : '';
    } catch {
      throw new Error(`The conversations worker ${label} secret must be a token or JSON with apiKey.`);
    }
  }
  if (!token) throw new Error(`The conversations worker ${label} secret is empty.`);
  return token;
}

/** Fund price/holdings calls read STOCKFIT_API_KEY; load it before the first sync tick. */
async function ensureStockFitKey(signal: AbortSignal) {
  if (process.env.STOCKFIT_API_KEY?.trim() && stockFitExpiresAt > Date.now()) return;
  const secretId = process.env.AGENT_FEED_STOCKFIT_SECRET_ARN?.trim();
  if (!secretId) throw new Error('The conversations worker needs a StockFit secret ARN.');
  process.env.STOCKFIT_API_KEY = apiKeyFromSecret(await readSecret(secretId, signal), 'StockFit');
  stockFitExpiresAt = Date.now() + SECRET_TTL_MS;
}

async function getProvider(signal: AbortSignal): Promise<AgentFeedTextProvider> {
  if (cached && cached.expiresAt > Date.now()) return cached.provider;
  const secretId = process.env.AGENT_FEED_GROK_SECRET_ARN?.trim();
  if (!secretId) throw new Error('The conversations worker needs a Grok secret ARN.');
  const value = apiKeyFromSecret(await readSecret(secretId, signal), 'Grok');
  const provider = getGrokFeedTextProvider(value, 'public-feed');
  if (!provider) throw new Error('The conversations worker could not initialize Grok.');
  cached = { provider, expiresAt: Date.now() + SECRET_TTL_MS };
  return provider;
}

const lazyProvider: AgentFeedTextProvider = {
  async generate(context, signal) {
    const provider = await getProvider(signal);
    return provider.generate(context, signal);
  },
};

/** EventBridge is the only public-feed scheduler; neither Home nor this handler exposes a job URL. */
export async function handler() {
  await ensureStockFitKey(AbortSignal.timeout(3_000));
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
