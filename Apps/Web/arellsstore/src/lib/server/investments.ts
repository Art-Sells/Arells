import { authSecretConfigured } from '../auth/session';
import { agentEnvironment } from './agentEnvironment';
import { s3BucketNameOrThrow } from './s3Bucket';
import { createInvestmentService } from './investments/service';
import { createSnapTradeProvider } from './investments/snaptrade';
import { createInvestmentStore, parseInvestmentEncryptionKey } from './investments/storage';
import { InvestmentError } from './investments/types';
import type { InvestmentSnapshot } from './investments/types';

export type { InvestmentSnapshot } from './investments/types';
export { InvestmentError } from './investments/types';
export { validInvestmentConnectionId } from './investments/service';

export function investmentConnectionOrigin(): string | null {
  const raw = agentEnvironment('INVESTMENT_CONNECTIONS_ORIGIN');
  if (!raw || !URL.canParse(raw)) return null;
  const url = new URL(raw);
  if (url.username || url.password || url.pathname !== '/' || url.search || url.hash) return null;
  const allowed = url.protocol === 'https:' ||
    (url.protocol === 'http:' && ['localhost', '127.0.0.1'].includes(url.hostname) && process.env.NODE_ENV !== 'production');
  return allowed ? url.origin : null;
}

function config() {
  const key = parseInvestmentEncryptionKey(agentEnvironment('INVESTMENT_CONNECTIONS_ENCRYPTION_KEY'));
  const clientId = agentEnvironment('SNAPTRADE_CLIENT_ID');
  const consumerKey = agentEnvironment('SNAPTRADE_CONSUMER_KEY');
  let hasBucket = false;
  if (key) {
    try {
      s3BucketNameOrThrow();
      hasBucket = true;
    } catch {
      // Respect the feature's disabled state until private storage is configured.
    }
  }
  const store = key && hasBucket ? createInvestmentStore(key) : undefined;
  const provider = clientId && consumerKey ? createSnapTradeProvider(clientId, consumerKey) : undefined;
  const origin = investmentConnectionOrigin();
  return {
    configured: Boolean(store && provider && origin && authSecretConfigured()),
    service: store ? createInvestmentService(store, provider) : undefined,
    origin,
    provider,
  };
}

function enabledService() {
  const { configured, service, origin } = config();
  if (!configured || !service || !origin) throw new InvestmentError('Investment connections are currently unavailable.', 503);
  return { service, origin };
}

export async function readInvestmentSnapshot(email: string): Promise<InvestmentSnapshot | null> {
  return await config().service?.read(email) ?? null;
}

/** Reconciles provider status and imports available read-only data for a scheduled job. */
export async function syncInvestmentSnapshot(
  email: string,
  options?: { refresh?: boolean },
): Promise<InvestmentSnapshot | null> {
  const { service, provider } = config();
  return service && provider ? service.sync(email, options) : null;
}

export async function readInvestmentConnectionStatus(email: string) {
  const { configured, service } = config();
  return service ? service.status(email, configured) : { status: 'disconnected', configured, connections: [] } as const;
}

export function startInvestmentConnection(email: string, sessionToken: string, connectionId?: string) {
  const { service, origin } = enabledService();
  return service.start(email, sessionToken, origin, connectionId);
}

export function completeInvestmentConnection(
  email: string, sessionToken: string, nonce: string, status?: string, connectionId?: string,
) {
  return enabledService().service.complete(email, sessionToken, nonce, status, connectionId);
}

export function disconnectInvestmentConnection(email: string, connectionId: string) {
  return enabledService().service.disconnect(email, connectionId);
}

export function cancelPendingInvestmentConnection(email: string) {
  return enabledService().service.cancelPending(email);
}

export async function syncInvestmentConnection(email: string, connectionId?: string): Promise<void> {
  await enabledService().service.sync(email, { connectionId, reportErrors: true });
}
