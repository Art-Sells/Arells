import { createHash, randomInt, randomUUID } from 'node:crypto';
import { getServerS3 } from './awsS3';
import { isStablecoin } from '../assetDisplayName';
import { readInvestmentSnapshot } from './investments';
import { s3BucketNameOrThrow } from './s3Bucket';

/** Server-only record. Project the permitted fields before passing it to a client. */
export interface AgentProfile {
  id: string;
  email: string;
  handle: string;
  name: string;
  avatarUrl: string | null;
  sharedSymbols: string[];
  publishingEnabled: boolean;
  handleChangedAt: string | null;
}

export type AgentBadge = { symbol: string; tone: 'crypto' | 'stock' | 'fund' | 'other' };
export type AgentProfilePatch = Partial<Pick<AgentProfile, 'name' | 'handle' | 'sharedSymbols' | 'publishingEnabled'>>;
export type AgentOwnerView = Pick<AgentProfile, 'id' | 'handle' | 'name' | 'avatarUrl' | 'sharedSymbols' | 'publishingEnabled'> & {
  /** When the 30-day wait after a username change ends; null when the username can change now. */
  handleLockedUntil: string | null;
};
export type HandleAvailability = 'available' | 'exists' | 'unavailable' | 'invalid';
type ProfileChanges = AgentProfilePatch & { avatarVersion?: string | null; handleChangedAt?: string };
type StoredProfile = Omit<AgentProfile, 'avatarUrl' | 'handleChangedAt'> & {
  avatarVersion: string | null;
  aliases: string[];
  handleChangedAt?: string;
  pending?: { name: string; handle: string; changes: ProfileChanges };
};
type Versioned<T> = { value: T; etag: string };
type OwnerPointer = { id: string };

const ROOT = 'ACF/private/agent-profiles/v1';
const RECORDS = `${ROOT}/records/`;
const ID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const HANDLE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
// Match the normalized investment feed, including share classes, funds and option symbols.
const SYMBOL = /^[A-Z0-9][A-Z0-9 ._:/^&+=-]{0,63}$/;
const MAX_ATTEMPTS = 12;
const MAX_SHARED_SYMBOLS = 30;
const HANDLE_CHANGE_INTERVAL_MS = 30 * 86_400_000;
const INVALID_HANDLE = 'Use 2–40 letters, numbers or hyphens.';
const HANDLE_EXISTS = 'Username exists';
const HANDLE_UNAVAILABLE = 'Username not available';
// Top-level pages and redirects win over /[agentName], so a matching handle could never be reached.
const RESERVED_HANDLES = new Set([
  '404', '500', 'about', 'analytics-internal', 'api', 'arells', 'artificialintelligence', 'auth', 'blog', 'dashboard', 'discussion-preview',
  'earn-money-weekly', 'favicon', 'feed-status', 'forgot-password', 'home', 'images', 'index', 'login', 'logout', 'metrics',
  'my-account', 'my-character', 'my-characters', 'my-financial-benefits', 'my-investments', 'my-portfolio',
  'my-portfolio-preview', 'my-weekly-earnings', 'privacy', 'contact',
  'reset-password', 'robots', 'sacfmtest', 'scafmtest', 'settings', 'signin', 'signup', 'sitemap', 'terms', 'thebitcoinalienrace',
  'vavity', 'verify', 'bitcoin', 'bitcoin-cash', 'ethereum', 'bnb', 'solana', 'tron', 'cardano',
  'stellar', 'chainlink', 'dogecoin', 'xrp', 'amazon', 'alphabet', 'apple', 'microsoft', 'nvidia',
  'spacex',
]);
const PREFIXES = ['Astra', 'Cipher', 'Echo', 'Lumen', 'Nova', 'Orion', 'Pixel', 'Quasar', 'Vega', 'Zenith'];
const SUFFIXES = ['Circuit', 'Cosmos', 'Delta', 'Flux', 'Glyph', 'Pulse', 'Signal', 'Synth', 'Vector', 'Wave'];

export class AgentProfileError extends Error {
  constructor(public readonly status: number, message: string) {
    super(message);
    this.name = 'AgentProfileError';
  }
}

const recordKey = (id: string) => `${RECORDS}${id}.json`;
const handleKey = (handle: string) => `${ROOT}/handles/${handle}.json`;
const ownerKey = (email: string) => `${ROOT}/owners/${createHash('sha256').update(email).digest('hex')}.json`;
export const agentAvatarKey = (id: string, version: string) => `${ROOT}/avatars/${id}/${version}.webp`;

function isMissing(error: unknown): boolean {
  const failure = error as { statusCode?: number; code?: string };
  return failure.statusCode === 404 || failure.code === 'NoSuchKey';
}

function isWriteConflict(error: unknown): boolean {
  const failure = error as { statusCode?: number; code?: string };
  return failure.statusCode === 412 || failure.statusCode === 409
    || failure.code === 'PreconditionFailed' || failure.code === 'ConditionalRequestConflict';
}

async function readJson<T>(key: string): Promise<Versioned<T> | null> {
  try {
    const result = await getServerS3().getObject({ Bucket: s3BucketNameOrThrow(), Key: key }).promise();
    if (!result.Body || !result.ETag) throw new Error('Invalid agent profile object');
    return { value: JSON.parse(result.Body.toString()) as T, etag: result.ETag };
  } catch (error) {
    if (isMissing(error)) return null;
    throw error;
  }
}

async function writeJson<T>(key: string, value: T, previousETag?: string): Promise<boolean> {
  try {
    const request = getServerS3().putObject({
      Bucket: s3BucketNameOrThrow(),
      Key: key,
      Body: JSON.stringify(value),
      CacheControl: 'private, no-store',
      ContentType: 'application/json',
      ...(!previousETag ? { IfNoneMatch: '*' } : {}),
    });
    // The installed SDK models If-None-Match on PUT, but not If-Match. S3 supports both.
    // Attach the latter before signing, as the private investment store does.
    if (previousETag) request.on('build', () => { request.httpRequest.headers['If-Match'] = previousETag; });
    await request.promise();
    return true;
  } catch (error) {
    if (isWriteConflict(error)) return false;
    throw error;
  }
}

function avatarUrl(id: string, version: string | null): string | null {
  return version ? `/api/agent-profile/avatar?id=${id}&v=${version}` : null;
}

function materialize(profile: StoredProfile): AgentProfile {
  const { id, email, handle, name, sharedSymbols, publishingEnabled, avatarVersion, handleChangedAt } = profile;
  return {
    id, email, handle, name, avatarUrl: avatarUrl(id, avatarVersion), sharedSymbols, publishingEnabled,
    handleChangedAt: handleChangedAt ?? null,
  };
}

function handleLockedUntil(changedAt: string | null | undefined): string | null {
  const unlocks = changedAt ? Date.parse(changedAt) + HANDLE_CHANGE_INTERVAL_MS : NaN;
  return unlocks > Date.now() ? new Date(unlocks).toISOString() : null;
}

export function agentOwnerView({
  id, handle, name, avatarUrl, sharedSymbols, publishingEnabled, handleChangedAt,
}: AgentProfile): AgentOwnerView {
  return { id, handle, name, avatarUrl, sharedSymbols, publishingEnabled, handleLockedUntil: handleLockedUntil(handleChangedAt) };
}

/** Public agents live at market-…, so those links can't belong to a member. */
function handleProblem(handle: string): Exclude<HandleAvailability, 'available' | 'exists'> | null {
  if (handle.length < 2 || handle.length > 40 || !HANDLE.test(handle)) return 'invalid';
  return RESERVED_HANDLES.has(handle) || handle.startsWith('market-') ? 'unavailable' : null;
}

function parseHandle(input: string): string {
  const handle = input.trim().toLowerCase();
  const problem = handleProblem(handle);
  if (problem === 'invalid') throw new AgentProfileError(400, INVALID_HANDLE);
  if (problem === 'unavailable') throw new AgentProfileError(409, HANDLE_UNAVAILABLE);
  return handle;
}

/** Display names aren't unique and don't set the profile link; only the username does. */
function parseName(input: string): string {
  const name = input.normalize('NFKC').trim().replace(/ +/g, ' ');
  if (name.length < 2 || name.length > 40 || !/^[\p{L}\p{N}]+(?:[ .'’-][\p{L}\p{N}]+)*$/u.test(name)) {
    throw new AgentProfileError(400, 'Use 2–40 characters: letters, numbers, spaces, periods, apostrophes or hyphens.');
  }
  return name;
}

function defaultName() {
  const name = `${PREFIXES[randomInt(PREFIXES.length)]} ${SUFFIXES[randomInt(SUFFIXES.length)]} ${randomInt(1000, 10000)}`;
  return { name, handle: name.toLowerCase().replace(/ /g, '-') };
}

async function getOwnerId(email: string): Promise<string> {
  const key = ownerKey(email);
  const id = randomUUID();
  for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt++) {
    const existing = await readJson<OwnerPointer>(key);
    if (existing) return existing.value.id;
    if (await writeJson(key, { id })) return id;
  }
  throw new AgentProfileError(503, 'Couldn’t open your profile. Please try again.');
}

async function claimHandle(handle: string, id: string): Promise<boolean> {
  const key = handleKey(handle);
  for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt++) {
    const existing = await readJson<OwnerPointer>(key);
    if (existing) return existing.value.id === id;
    if (await writeJson(key, { id })) return true;
  }
  throw new AgentProfileError(503, 'Couldn’t save your profile link. Please try again.');
}

/**
 * Persist the intent before claiming the handle. Any later owner request can complete a timed-out
 * rename, and the old link remains canonical until the new claim and record update both succeed.
 * The conditional record write also prevents two owner requests from reserving divergent names.
 */
async function finishPending({ value, etag }: Versioned<StoredProfile>): Promise<boolean> {
  const { pending, ...profile } = value;
  if (!pending) return true;
  const claimed = await claimHandle(pending.handle, profile.id);
  const aliases = [...new Set([...profile.aliases, profile.handle])]
    .filter((alias) => alias && alias !== pending.handle);
  const next = claimed
    ? { ...profile, ...pending.changes, name: pending.name, handle: pending.handle, aliases }
    : profile;
  await writeJson(recordKey(profile.id), next, etag);
  return claimed;
}

async function getReadyOwnerRecord(email: string): Promise<Versioned<StoredProfile>> {
  const normalizedEmail = email.trim().toLowerCase();
  if (!normalizedEmail) throw new AgentProfileError(401, 'Sign in to open your profile.');
  const id = await getOwnerId(normalizedEmail);
  const key = recordKey(id);
  for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt++) {
    const existing = await readJson<StoredProfile>(key);
    if (!existing) {
      await writeJson<StoredProfile>(key, {
        id, email: normalizedEmail, handle: '', name: '', avatarVersion: null,
        aliases: [], sharedSymbols: [], publishingEnabled: false,
        pending: { ...defaultName(), changes: {} },
      });
    } else {
      if (existing.value.email !== normalizedEmail) throw new AgentProfileError(403, 'Profile access denied.');
      if (existing.value.pending) await finishPending(existing);
      else if (existing.value.handle) return existing;
      else {
        // A randomly generated name was already claimed. Retry while preserving the original ID.
        await writeJson(key, { ...existing.value, pending: { ...defaultName(), changes: {} } }, existing.etag);
      }
    }
  }
  throw new AgentProfileError(503, 'Couldn’t open your profile. Please try again.');
}

export async function ensureAgentProfile(email: string): Promise<AgentProfile> {
  return materialize((await getReadyOwnerRecord(email)).value);
}

export async function getAgentProfileById(id: string): Promise<AgentProfile | null> {
  if (!ID.test(id)) return null;
  const record = await readJson<StoredProfile>(recordKey(id));
  return record?.value.handle ? materialize(record.value) : null;
}

export async function getAgentProfileByEmail(email: string): Promise<AgentProfile | null> {
  const normalized = email.trim().toLowerCase();
  if (!normalized) return null;
  const pointer = await readJson<OwnerPointer>(ownerKey(normalized));
  const profile = pointer ? await getAgentProfileById(pointer.value.id) : null;
  return profile?.email === normalized ? profile : null;
}

export async function assertAgentProfileOwner(id: unknown, email: string): Promise<AgentProfile> {
  const profile = typeof id === 'string' ? await getAgentProfileById(id) : null;
  if (profile?.email !== email.trim().toLowerCase()) {
    throw new AgentProfileError(403, 'Profile access denied.');
  }
  return profile;
}

export async function getAgentProfileByHandle(handle: string): Promise<AgentProfile | null> {
  const normalized = handle.toLowerCase();
  if (normalized.length < 2 || normalized.length > 40 || !HANDLE.test(normalized) || RESERVED_HANDLES.has(normalized)) return null;
  const pointer = await readJson<OwnerPointer>(handleKey(normalized));
  if (!pointer || !ID.test(pointer.value.id)) return null;
  const record = await readJson<StoredProfile>(recordKey(pointer.value.id));
  if (!record || (record.value.handle !== normalized && !record.value.aliases.includes(normalized))) return null;
  return materialize(record.value);
}

/** The saved photo behind a profile's `avatarUrl`; null when there isn't one. */
export async function readAgentAvatar(profile: Pick<AgentProfile, 'id' | 'avatarUrl'>): Promise<Buffer | null> {
  const version = /[?&]v=([^&]+)$/.exec(profile.avatarUrl ?? '')?.[1];
  if (!version || profile.avatarUrl !== avatarUrl(profile.id, version)) return null;
  const { Body } = await getServerS3().getObject({
    Bucket: s3BucketNameOrThrow(), Key: agentAvatarKey(profile.id, version),
  }).promise();
  return Buffer.isBuffer(Body) ? Body : null;
}

export async function listPublishingAgentProfiles(limit = 100): Promise<AgentProfile[]> {
  return listAgentProfiles(limit, (profile) => profile.publishingEnabled);
}

/** Every member profile, published or not. Used by background jobs that keep holdings current. */
export async function listAllAgentProfiles(limit = 1000): Promise<AgentProfile[]> {
  return listAgentProfiles(limit, () => true);
}

async function listAgentProfiles(limit: number, include: (profile: AgentProfile) => boolean): Promise<AgentProfile[]> {
  const max = Number.isFinite(limit) ? Math.max(0, Math.floor(limit)) : 0;
  const result: AgentProfile[] = [];
  let token: string | undefined;
  while (result.length < max) {
    const page = await getServerS3().listObjectsV2({
      Bucket: s3BucketNameOrThrow(), Prefix: RECORDS, ContinuationToken: token, MaxKeys: 100,
    }).promise();
    const keys = (page.Contents ?? []).flatMap(({ Key }) =>
      Key?.endsWith('.json') && ID.test(Key.slice(RECORDS.length, -'.json'.length)) ? [Key] : []);
    for (let cursor = 0; cursor < keys.length && result.length < max; cursor += 8) {
      const batch = await Promise.all(keys.slice(cursor, cursor + 8).map((key) => readJson<StoredProfile>(key)));
      for (const record of batch) {
        const profile = record?.value.handle ? materialize(record.value) : null;
        if (profile && include(profile)) result.push(profile);
        if (result.length >= max) break;
      }
    }
    token = page.NextContinuationToken;
    if (!token) break;
  }
  return result;
}


const MIN_HOLDING_USD = 0.01;

export async function getAvailableAgentSymbols(email: string, includeRecentTrades = true): Promise<AgentBadge[]> {
  const snapshot = await readInvestmentSnapshot(email);
  const symbols = new Map<string, { badge: AgentBadge; value: number; hasValue: boolean }>();
  for (const position of snapshot?.positions ?? []) {
    const symbol = position.symbol.trim().toUpperCase();
    if (!SYMBOL.test(symbol) || isStablecoin(symbol)) continue;
    const hasValue = typeof position.marketValue === 'number' && Number.isFinite(position.marketValue);
    if (hasValue && position.marketValue! < MIN_HOLDING_USD) continue;
    const existing = symbols.get(symbol);
    if (existing) {
      if (hasValue) {
        existing.value += position.marketValue!;
        existing.hasValue = true;
      }
      continue;
    }
    const assetClass = position.assetClass.toLowerCase();
    const tone = /crypto|digital.asset/.test(assetClass) ? 'crypto'
      : /fund|etf/.test(assetClass) ? 'fund' : /equity|stock/.test(assetClass) ? 'stock' : 'other';
    symbols.set(symbol, { badge: { symbol, tone }, value: hasValue ? position.marketValue! : 0, hasValue });
  }
  if (includeRecentTrades) {
    const earliest = Date.now() - 30 * 86_400_000;
    for (const activity of snapshot?.activities ?? []) {
      if (activity.type !== 'BUY' && activity.type !== 'SELL') continue;
      const time = Date.parse(activity.time);
      const symbol = activity.symbol?.trim().toUpperCase();
      if (Number.isFinite(time) && time >= earliest && symbol && SYMBOL.test(symbol) && !isStablecoin(symbol) && !symbols.has(symbol)) {
        symbols.set(symbol, { badge: { symbol, tone: 'other' }, value: -1, hasValue: false });
      }
    }
  }
  return [...symbols.values()]
    .sort((a, b) => {
      if (a.hasValue !== b.hasValue) return a.hasValue ? -1 : 1;
      if (a.value !== b.value) return b.value - a.value;
      return a.badge.symbol.localeCompare(b.badge.symbol);
    })
    .map(({ badge }) => badge);
}

export async function getPublicAgentBadges(profile: AgentProfile): Promise<AgentBadge[]> {
  if (!profile.sharedSymbols.length) return [];
  const selected = new Set(profile.sharedSymbols);
  // Fail closed on snapshot failures; the public view never falls back to private holdings.
  const available = await getAvailableAgentSymbols(profile.email, false).catch(() => []);
  return available.filter(({ symbol }) => selected.has(symbol));
}

async function changeAgentProfile(
  email: string, { name: rawName, handle: rawHandle, ...changes }: ProfileChanges,
): Promise<{ profile: AgentProfile; previousAvatar: string | null }> {
  const named = rawName === undefined ? undefined : parseName(rawName);
  const handle = rawHandle === undefined ? undefined : parseHandle(rawHandle);
  for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt++) {
    const current = await getReadyOwnerRecord(email);
    const key = recordKey(current.value.id);
    const name = named ?? current.value.name;
    if (handle && handle !== current.value.handle) {
      if (handleLockedUntil(current.value.handleChangedAt)) {
        throw new AgentProfileError(429, 'You can change your username once every 30 days.');
      }
      const pending = { name, handle, changes: { ...changes, handleChangedAt: new Date().toISOString() } };
      if (!(await writeJson(key, { ...current.value, pending }, current.etag))) continue;
      // Re-read the version written above. Another owner request may already have completed it.
      for (let finish = 0; finish < MAX_ATTEMPTS; finish++) {
        const saved = await readJson<StoredProfile>(key);
        if (saved?.value.pending?.handle === handle) {
          if (await finishPending(saved)) continue;
        } else if (saved && (saved.value.handle === handle || saved.value.aliases.includes(handle))) {
          return { profile: materialize(saved.value), previousAvatar: current.value.avatarVersion };
        }
        throw new AgentProfileError(409, HANDLE_EXISTS);
      }
      break;
    }
    const next = { ...current.value, ...changes, name };
    if (await writeJson(key, next, current.etag)) {
      return { profile: materialize(next), previousAvatar: current.value.avatarVersion };
    }
  }
  throw new AgentProfileError(503, 'Your profile changed while saving. Please try again.');
}

/** Old usernames keep pointing at their owner, so only that owner sees them as available. */
export async function checkAgentHandle(email: string, input: string): Promise<HandleAvailability> {
  const handle = input.trim().toLowerCase();
  const problem = handleProblem(handle);
  if (problem) return problem;
  const [owner, claim] = await Promise.all([
    readJson<OwnerPointer>(ownerKey(email.trim().toLowerCase())),
    readJson<OwnerPointer>(handleKey(handle)),
  ]);
  return !claim || claim.value.id === owner?.value.id ? 'available' : 'exists';
}

export async function updateAgentProfile(email: string, patch: AgentProfilePatch): Promise<AgentProfile> {
  const { name, handle, sharedSymbols, publishingEnabled } = patch;
  const changes: AgentProfilePatch = {};
  if (name !== undefined) changes.name = name;
  if (handle !== undefined) changes.handle = handle;
  if (publishingEnabled !== undefined) changes.publishingEnabled = publishingEnabled;
  if (sharedSymbols !== undefined) {
    const normalized = [...new Set(sharedSymbols.map((symbol) => symbol.trim().toUpperCase()))].sort();
    if (normalized.length > MAX_SHARED_SYMBOLS || normalized.some((symbol) => !SYMBOL.test(symbol))) {
      throw new AgentProfileError(400, `Choose up to ${MAX_SHARED_SYMBOLS} synced symbols.`);
    }
    if (normalized.length) {
      const allowed = new Set((await getAvailableAgentSymbols(email)).map(({ symbol }) => symbol));
      if (normalized.some((symbol) => !allowed.has(symbol))) {
        throw new AgentProfileError(400, 'Some symbols are no longer synced. Refresh your connections and try again.');
      }
    }
    changes.sharedSymbols = normalized;
  }
  return (await changeAgentProfile(email, changes)).profile;
}

/**
 * Keeps the member's shared holdings synced with their current non-stablecoin positions
 * (adding newly bought assets and removing sold ones), and turns publishing on for a first link.
 */
export async function shareSyncedHoldingsByDefault(email: string): Promise<AgentProfile | null> {
  const profile = await getAgentProfileByEmail(email);
  if (!profile) return null;
  const available = (await getAvailableAgentSymbols(email, false))
    .map(({ symbol }) => symbol)
    .slice(0, MAX_SHARED_SYMBOLS);
  if (!available.length) return profile;
  const next = [...new Set(available)].sort();
  const current = [...profile.sharedSymbols].sort();
  const unchanged = next.length === current.length && next.every((symbol, i) => symbol === current[i]);
  if (unchanged) return profile;
  const patch: AgentProfilePatch = profile.sharedSymbols.length
    ? { sharedSymbols: next }
    : { sharedSymbols: next, publishingEnabled: true };
  return updateAgentProfile(email, patch);
}

export async function updateAgentAvatar(email: string, version: string | null) {
  if (version !== null && !ID.test(version)) throw new AgentProfileError(400, 'Invalid photo version.');
  return changeAgentProfile(email, { avatarVersion: version });
}
