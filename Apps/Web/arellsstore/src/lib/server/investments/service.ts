import { createHash, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import { getVerifiedPortfolioPerformance, type PortfolioObservation } from './portfolioPerformance';
import { refreshIsDue } from './refreshInterval';
import { InvestmentError } from './types';
import type { InvestmentProvider, InvestmentSnapshot, ProviderConnection, ProviderCredentials } from './types';

type ConnectionStatus = 'connected' | 'pending' | 'disabled' | 'stale' | 'error';
type StoredConnection = {
  id: string;
  name: string;
  status: ConnectionStatus;
  snapshot?: InvestmentSnapshot;
  lastAttemptAt?: number;
  /** When the brokerage refresh was last requested. Enforces the cooldown across every caller. */
  lastRefreshAt?: number;
};
type PendingReturn = {
  nonceHash: string;
  sessionHash: string;
  openedAt: number;
  expiresAt: number;
  baseline: string[];
  reconnectId?: string;
  returnedId?: string;
};

export type InvestmentState = {
  credentials?: ProviderCredentials;
  pending?: PendingReturn;
  connections: StoredConnection[];
  deleting?: { id: string; queued?: true }[];
  lastError?: string;
  lease?: { expiresAt: number };
  syncLease?: { id: string; expiresAt: number };
  portfolioHistory?: PortfolioObservation[];
};
export interface InvestmentStore {
  read(owner: string): Promise<{ state: InvestmentState; version: string } | null>;
  write(owner: string, version: string | null, state: InvestmentState): Promise<string | null>;
}
export type InvestmentReturn = 'connected' | 'pending' | 'abandoned' | 'expired' | 'error' | 'busy';

const PORTAL_RETURN_TTL_MS = 30 * 60_000;
const LEASE_TTL_MS = 90_000;
const digest = (value: string) => createHash('sha256').update(value).digest('hex');
export const investmentOwner = (email: string) => digest(email.trim().toLowerCase());
export const validInvestmentConnectionId = (id: unknown): id is string =>
  typeof id === 'string' && /^[a-z0-9][a-z0-9_-]{0,127}$/i.test(id);

function matchesDigest(value: string, hash: string): boolean {
  return timingSafeEqual(Buffer.from(digest(value), 'hex'), Buffer.from(hash, 'hex'));
}

function busy() {
  return new InvestmentError('Another investment connection update is in progress. Please retry shortly.', 409);
}

function unavailable() {
  return new InvestmentError('Investment connections are currently unavailable.', 503);
}

function observedPortfolio(state: InvestmentState): PortfolioObservation | null {
  const snapshots = state.connections.flatMap((connection) =>
    connection.status === 'connected' && connection.snapshot?.valuations?.length ? [connection.snapshot] : [],
  );
  if (!snapshots.length || snapshots.length !== state.connections.length) return null;
  const times = snapshots.map(({ updatedAt }) => Date.parse(updatedAt));
  const oldest = Math.min(...times);
  const newest = Math.max(...times);
  if (!Number.isFinite(newest) || newest - oldest > 30 * 60_000) return null;
  const accounts = snapshots.flatMap(({ valuations }) => valuations ?? []);
  if (new Set(accounts.map(({ id }) => id)).size !== accounts.length) return null;
  return {
    observedAt: new Date(newest).toISOString(),
    accounts,
    positions: snapshots.flatMap(({ positions }) => positions),
  };
}

function rememberPortfolio(state: InvestmentState) {
  const observation = observedPortfolio(state);
  if (!observation) return;
  const day = observation.observedAt.slice(0, 10);
  state.portfolioHistory = [observation, ...(state.portfolioHistory ?? [])
    .filter(({ observedAt }) => observedAt.slice(0, 10) < day)].slice(0, 7);
}

function snapshotFor(state: InvestmentState): InvestmentSnapshot | null {
  const snapshots = state.connections.flatMap((connection) => connection.snapshot ?? []);
  if (!snapshots.length) return null;
  const activities = new Map<string, InvestmentSnapshot['activities'][number]>();
  for (const snapshot of snapshots) {
    for (const activity of snapshot.activities) activities.set(activity.id, activity);
  }
  const orderedActivities = [...activities.values()].sort((a, b) => b.time.localeCompare(a.time) || a.id.localeCompare(b.id));
  const observed = observedPortfolio(state);
  const performance = observed
    ? getVerifiedPortfolioPerformance(state.portfolioHistory ?? [], observed.accounts, orderedActivities)
    : state.connections.length === 1 && state.connections[0].status === 'connected' && snapshots[0].performance?.confirmed
      ? snapshots[0].performance : undefined;
  // An aggregate is only as recent as the oldest included connection.
  return {
    updatedAt: snapshots.reduce((oldest, item) => item.updatedAt < oldest ? item.updatedAt : oldest, snapshots[0].updatedAt),
    positions: snapshots.flatMap((item) => item.positions),
    activities: orderedActivities,
    ...(performance ? { performance } : {}),
  };
}

export function createInvestmentService(store: InvestmentStore, provider?: InvestmentProvider) {
  function requireProvider() {
    if (!provider) throw unavailable();
    return provider;
  }

  async function mutate<T>(
    owner: string,
    work: (state: InvestmentState, save: () => Promise<void>) => Promise<T>,
  ): Promise<T> {
    const found = await store.read(owner);
    if (found?.state.lease && found.state.lease.expiresAt > Date.now()) throw busy();
    const state = found?.state ?? { connections: [] };
    const expiresAt = Date.now() + LEASE_TTL_MS;
    state.lease = { expiresAt };
    let version = await store.write(owner, found?.version ?? null, state);
    if (!version) throw busy();
    let persisted = structuredClone(state);
    const save = async () => {
      if (Date.now() >= expiresAt) throw busy();
      const next = await store.write(owner, version, state);
      if (!next) throw busy();
      version = next;
      persisted = structuredClone(state);
    };

    try {
      return await work(state, save);
    } finally {
      // Only release our revision. If cleanup is interrupted, the lease expires.
      delete persisted.lease;
      await store.write(owner, version, persisted).catch(() => undefined);
    }
  }

  function reconcile(state: InvestmentState, remote: ProviderConnection[]) {
    const byId = new Map(remote.map((connection) => [connection.id, connection]));
    const previousCount = state.connections.length;
    state.connections = state.connections.flatMap((connection) => {
      const verified = byId.get(connection.id);
      if (!verified?.readOnly) return [];
      const status = verified.disabled ? 'disabled' : connection.status === 'disabled' ? 'pending' : connection.status;
      return [{ ...connection, name: verified.name, status }];
    });
    if (state.connections.length < previousCount) delete state.portfolioHistory;
    state.deleting = state.deleting?.filter((connection) => byId.has(connection.id));
  }

  function verifyPending(state: InvestmentState, remote: ProviderConnection[]): InvestmentReturn {
    const pending = state.pending;
    if (!pending?.returnedId) return 'error';
    const candidate = remote.find(({ id }) => id === pending.returnedId);
    if (!candidate || candidate.disabled) return 'pending';
    const previous = state.connections.find(({ id }) => id === candidate.id);
    const createdAt = candidate.createdAt ? Date.parse(candidate.createdAt) : NaN;
    const newConnection = !pending.baseline.includes(candidate.id) &&
      (!Number.isFinite(createdAt) || createdAt >= pending.openedAt - 60_000);
    const matchesStart = pending.reconnectId ? pending.reconnectId === candidate.id : Boolean(previous || newConnection);
    if (!candidate.readOnly || !matchesStart || state.deleting?.some(({ id }) => id === candidate.id)) {
      delete state.pending;
      state.lastError = 'The brokerage connection could not be verified. Start a new connection and try again.';
      return 'error';
    }
    if (previous) {
      previous.name = candidate.name;
      if (pending.reconnectId) previous.status = 'pending';
    } else {
      state.connections.push({ id: candidate.id, name: candidate.name, status: 'pending' });
    }
    delete state.pending;
    delete state.lastError;
    return 'connected';
  }

  async function syncOne(
    state: InvestmentState, connection: StoredConnection, signal: AbortSignal, refresh = false,
  ): Promise<InvestmentError | undefined> {
    connection.lastAttemptAt = Date.now();
    try {
      const adapter = requireProvider();
      const refreshDue = !connection.lastRefreshAt || refreshIsDue(connection.lastRefreshAt);
      if (refresh && refreshDue && adapter.refresh) {
        // Record the attempt first so a failing or rate-limited refresh still waits out the cooldown.
        connection.lastRefreshAt = Date.now();
        await adapter.refresh(state.credentials!, connection.id, signal).catch(() => undefined);
      }
      const result = await adapter.snapshot(state.credentials!, connection.id, signal);
      if (result.snapshot && (
        !result.pending
        || !connection.snapshot
        || (result.snapshot.positions.length > 0 && !connection.snapshot.positions.length)
      )) {
        connection.snapshot = result.snapshot;
      }
      connection.status = result.pending ? connection.snapshot ? 'stale' : 'pending' : 'connected';
    } catch (error) {
      connection.status = connection.snapshot ? 'stale' : 'error';
      return error instanceof InvestmentError ? error :
        new InvestmentError('Could not update investment data. Please try again.', 502);
    }
  }

  return {
    async status(email: string, configured: boolean) {
      const state = (await store.read(investmentOwner(email)))?.state;
      const connections = state?.connections.map(({ id, name, status }) => ({ id, name, status })) ?? [];
      const hasActive = connections.some(({ status }) => ['connected', 'pending', 'stale'].includes(status));
      const status = state?.pending && state.pending.expiresAt > Date.now() ? 'pending' :
        hasActive ? 'connected' : connections.length || state?.lastError ? 'error' : 'disconnected';
      return { status, configured, connections } as const;
    },

    async read(email: string) {
      const state = (await store.read(investmentOwner(email)))?.state;
      return state ? snapshotFor(state) : null;
    },

    async start(email: string, sessionToken: string, origin: string, reconnectId?: string) {
      const adapter = requireProvider();
      return mutate(investmentOwner(email), async (state, save) => {
        if (reconnectId && !state.connections.some(({ id }) => id === reconnectId)) {
          throw new InvestmentError('This investment connection was not found.', 404);
        }
        try {
          if (!state.credentials) {
            // Until registration succeeds there is no linked data. A fresh opaque
            // ID makes a timeout after remote registration recoverable without
            // rotating secrets or overwriting an established user's identity.
            state.credentials = await adapter.register(`arells-${randomUUID()}`);
            await save();
          }
          const remote = await adapter.list(state.credentials);
          reconcile(state, remote);
          await save();
          if (reconnectId) {
            const target = remote.find(({ id }) => id === reconnectId);
            if (!target?.readOnly) throw new InvestmentError('This investment connection was not found.', 404);
            if (!target.disabled) throw new InvestmentError('This investment connection is already active.', 409);
          }
          const nonce = randomBytes(32).toString('base64url');
          const callback = new URL('/api/investment-connections/callback', origin);
          callback.searchParams.set('state', nonce);
          const openedAt = Date.now();
          const url = await adapter.start(state.credentials, callback.href, reconnectId);
          state.pending = {
            nonceHash: digest(nonce), sessionHash: digest(sessionToken), openedAt,
            expiresAt: openedAt + PORTAL_RETURN_TTL_MS,
            baseline: remote.map(({ id }) => id), reconnectId,
          };
          delete state.lastError;
          await save();
          return url;
        } catch (error) {
          state.lastError = error instanceof InvestmentError ? error.message : 'Could not open the connection portal.';
          await save();
          throw error;
        }
      });
    },

    async complete(
      email: string, sessionToken: string, nonce: string,
      hintStatus: string | undefined, hintId: string | undefined,
    ): Promise<InvestmentReturn> {
      if (!/^[\w-]{43}$/.test(nonce)) return 'expired';
      const adapter = requireProvider();
      const owner = investmentOwner(email);
      // Invalid/foreign callbacks must not create records for users or consume live nonces.
      if (!(await store.read(owner))?.state.pending) return 'expired';
      return mutate(owner, async (state, save) => {
        const pending = state.pending;
        if (!pending || pending.expiresAt <= Date.now() || !state.credentials ||
            !matchesDigest(nonce, pending.nonceHash) || !matchesDigest(sessionToken, pending.sessionHash)) return 'expired';
        if (!pending.returnedId) {
          if (hintStatus !== 'SUCCESS' || !validInvestmentConnectionId(hintId)) {
            delete state.pending;
            if (hintStatus === 'ABANDONED') {
              await save();
              return 'abandoned';
            }
            state.lastError = 'The brokerage connection did not complete. Please try again.';
            await save();
            return 'error';
          }
          if ((pending.reconnectId && pending.reconnectId !== hintId) || state.deleting?.some(({ id }) => id === hintId)) {
            delete state.pending;
            state.lastError = 'The returned brokerage connection did not match this request.';
            await save();
            return 'error';
          }
          pending.returnedId = hintId;
          await save();
        }
        const returnedId = pending.returnedId;
        let remote: ProviderConnection[];
        try {
          remote = await adapter.list(state.credentials);
        } catch (error) {
          state.lastError = error instanceof InvestmentError ? error.message : 'Could not verify the brokerage connection.';
          await save();
          return 'pending';
        }
        // Verify before reconciliation so an unaccepted pre-existing/provider
        // connection cannot be promoted merely by a browser's SUCCESS flag.
        const outcome = verifyPending(state, remote);
        reconcile(state, remote);
        await save();
        const connection = state.connections.find(({ id }) => id === returnedId);
        if (outcome === 'connected' && connection && !connection.snapshot) {
          // Verification is durable before the optional fast initial import.
          const error = await syncOne(state, connection, AbortSignal.timeout(6_000));
          if (error) {
            connection.status = 'pending';
            state.lastError = error.message;
          }
          rememberPortfolio(state);
          // On storage interruption the verified result above is still durable.
          await save().catch(() => undefined);
        }
        return outcome;
      });
    },

    /** Drop an unfinished portal attempt after the user closes or abandons OAuth. */
    async cancelPending(email: string) {
      return mutate(investmentOwner(email), async (state, save) => {
        if (!state.pending) return;
        delete state.pending;
        await save();
      });
    },

    async disconnect(email: string, connectionId: string) {
      const adapter = requireProvider();
      return mutate(investmentOwner(email), async (state, save) => {
        if (!state.credentials || (!state.connections.some(({ id }) => id === connectionId) &&
            !state.deleting?.some(({ id }) => id === connectionId))) {
          throw new InvestmentError('This investment connection was not found.', 404);
        }
        state.connections = state.connections.filter(({ id }) => id !== connectionId);
        delete state.portfolioHistory;
        if (state.pending?.reconnectId === connectionId || state.pending?.returnedId === connectionId) delete state.pending;
        state.deleting ??= [];
        let removal = state.deleting.find(({ id }) => id === connectionId);
        if (!removal) {
          removal = { id: connectionId };
          state.deleting.push(removal);
        }
        delete state.lastError;
        // Remove local access and cached data before requesting asynchronous provider deletion.
        await save();
        if (removal.queued) return;
        try {
          await adapter.disconnect(state.credentials, connectionId);
          removal.queued = true;
        } catch (error) {
          state.lastError = 'Removed locally; brokerage disconnection is still pending. Try again shortly.';
          await save();
          throw new InvestmentError(state.lastError, error instanceof InvestmentError ? error.status : 502);
        }
        await save();
      });
    },

    async sync(email: string, options: { reportErrors?: boolean; connectionId?: string; refresh?: boolean } = {}) {
      const adapter = requireProvider();
      const owner = investmentOwner(email);
      const current = await store.read(owner);
      if (!current?.state.credentials) {
        if (options.connectionId) throw new InvestmentError('This investment connection was not found.', 404);
        return null;
      }
      const credentials = current.state.credentials;
      const { state } = current;
      const now = Date.now();
      if ((state.lease?.expiresAt ?? 0) > now || (state.syncLease?.expiresAt ?? 0) > now) throw busy();
      const syncId = randomUUID();
      const expiresAt = now + LEASE_TTL_MS;
      state.syncLease = { id: syncId, expiresAt };
      const revision = await store.write(owner, current.version, state);
      if (!revision) throw busy();
      // Sync must not block a portal return or disconnect. Its write is fenced
      // by the claimed revision so it cannot resurrect data they changed.
      const commit = async () => {
        if (Date.now() >= expiresAt) throw busy();
        delete state.syncLease;
        if (!(await store.write(owner, revision, state))) throw busy();
      };
      try {
        if (state.pending && state.pending.expiresAt <= Date.now()) delete state.pending;
        if (options.connectionId && !state.connections.some(({ id }) => id === options.connectionId)) {
          throw new InvestmentError('This investment connection was not found.', 404);
        }
        let remote: ProviderConnection[];
        try {
          remote = await adapter.list(credentials);
        } catch (error) {
          state.lastError = error instanceof InvestmentError ? error.message : 'Could not check the brokerage connections.';
          for (const connection of state.connections) {
            if (connection.status !== 'disabled') connection.status = connection.snapshot ? 'stale' : 'error';
          }
          await commit();
          if (options.reportErrors) throw error;
          return snapshotFor(state);
        }
        const verified = state.pending?.returnedId ? verifyPending(state, remote) : undefined;
        reconcile(state, remote);
        const budget = AbortSignal.timeout(18_000);
        let failure: InvestmentError | undefined;
        for (const removal of state.deleting ?? []) {
          if (removal.queued || budget.aborted) continue;
          try {
            await adapter.disconnect(credentials, removal.id);
            removal.queued = true;
          } catch (error) {
            if (error instanceof InvestmentError) failure ??= error;
          }
        }
        const candidates = state.connections
          .filter(({ id, status }) => status !== 'disabled' && (!options.connectionId || id === options.connectionId))
          .sort((a, b) => (a.lastAttemptAt ?? 0) - (b.lastAttemptAt ?? 0));
        for (const connection of candidates) {
          if (budget.aborted) break;
          const error = await syncOne(state, connection, budget, Boolean(options.refresh));
          if (error) failure ??= error;
        }
        if (failure) state.lastError = failure.message;
        else if (verified !== 'error' && !state.pending && !state.deleting?.some(({ queued }) => !queued)) delete state.lastError;
        rememberPortfolio(state);
        await commit();
        if (failure && options.reportErrors) throw failure;
        return snapshotFor(state);
      } finally {
        // Clear our marker after a competing mutation if its lease has already
        // finished; otherwise that mutation's data wins and the marker expires.
        await (async () => {
          const latest = await store.read(owner);
          if (latest?.state.syncLease?.id !== syncId || (latest.state.lease?.expiresAt ?? 0) > Date.now()) return;
          delete latest.state.syncLease;
          await store.write(owner, latest.version, latest.state);
        })().catch(() => undefined);
      }
    },
  };
}
