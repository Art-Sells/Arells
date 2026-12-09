import { createHash, randomInt, randomUUID } from 'node:crypto';
import { getServerS3 } from './awsS3';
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
}

export type AgentBadge = { symbol: string; tone: 'crypto' | 'stock' | 'fund' | 'other' };
export type AgentProfilePatch = Partial<Pick<AgentProfile, 'name' | 'sharedSymbols' | 'publishingEnabled'>>;
export type AgentOwnerView = Pick<AgentProfile, 'id' | 'handle' | 'name' | 'avatarUrl' | 'sharedSymbols' | 'publishingEnabled'>;
type ProfileChanges = AgentProfilePatch & { avatarVersion?: string | null };
type StoredProfile = Omit<AgentProfile, 'avatarUrl'> & {
  avatarVersion: string | null;
  aliases: string[];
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
const RESERVED_HANDLES = new Set([
  '404', '500', 'about', 'analytics-internal', 'api', 'arells', 'auth', 'dashboard', 'earn-money-weekly',
  'favicon', 'forgot-password', 'home', 'images', 'index', 'login', 'logout', 'metrics',
  'my-account', 'my-character', 'my-characters', 'my-investments', 'my-portfolio', 'privacy',
  'reset-password', 'robots', 'settings', 'signin', 'signup', 'sitemap', 'thebitcoinalienrace',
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
  const { id, email, handle, name, sharedSymbols, publishingEnabled, avatarVersion } = profile;
  return { id, email, handle, name, avatarUrl: avatarUrl(id, avatarVersion), sharedSymbols, publishingEnabled };
}

export function agentOwnerView({ id, handle, name, avatarUrl, sharedSymbols, publishingEnabled }: AgentProfile): AgentOwnerView {
  return { id, handle, name, avatarUrl, sharedSymbols, publishingEnabled };
}

function parseName(input: string): { name: string; handle: string } {
  const name = input.normalize('NFKC').trim().replace(/ +/g, ' ');
  if (name.length < 2 || name.length > 40 || !/^[\p{L}\p{N}]+(?:[ .'’-][\p{L}\p{N}]+)*$/u.test(name)) {
    throw new AgentProfileError(400, 'Use 2–40 characters: letters, numbers, spaces, periods, apostrophes or hyphens.');
  }
  const handle = name.normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase()
    .replace(/['’]/g, '').replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
  if (handle.length < 2) throw new AgentProfileError(400, 'Include at least two characters that work in a profile link.');
  if (RESERVED_HANDLES.has(handle) || handle.startsWith('market-')) {
    throw new AgentProfileError(409, 'That profile link is reserved.');
  }
  return { name, handle };
}

function defaultName() {
  return parseName(`${PREFIXES[randomInt(PREFIXES.length)]} ${SUFFIXES[randomInt(SUFFIXES.length)]} ${randomInt(1000, 10000)}`);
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

export async function listPublishingAgentProfiles(limit = 100): Promise<AgentProfile[]> {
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
        if (record?.value.handle && record.value.publishingEnabled) result.push(materialize(record.value));
        if (result.length >= max) break;
      }
    }
    token = page.NextContinuationToken;
    if (!token) break;
  }
  return result;
}

export async function getAvailableAgentSymbols(email: string, includeRecentTrades = true): Promise<AgentBadge[]> {
  const snapshot = await readInvestmentSnapshot(email);
  const symbols = new Map<string, AgentBadge>();
  for (const position of snapshot?.positions ?? []) {
    const symbol = position.symbol.trim().toUpperCase();
    if (!SYMBOL.test(symbol) || symbols.has(symbol)) continue;
    const assetClass = position.assetClass.toLowerCase();
    const tone = /crypto|digital.asset/.test(assetClass) ? 'crypto'
      : /fund|etf/.test(assetClass) ? 'fund' : /equity|stock/.test(assetClass) ? 'stock' : 'other';
    symbols.set(symbol, { symbol, tone });
  }
  if (includeRecentTrades) {
    const earliest = Date.now() - 30 * 86_400_000;
    for (const activity of snapshot?.activities ?? []) {
      if (activity.type !== 'BUY' && activity.type !== 'SELL') continue;
      const time = Date.parse(activity.time);
      const symbol = activity.symbol?.trim().toUpperCase();
      if (Number.isFinite(time) && time >= earliest && symbol && SYMBOL.test(symbol) && !symbols.has(symbol)) {
        symbols.set(symbol, { symbol, tone: 'other' });
      }
    }
  }
  return [...symbols.values()].sort((a, b) => a.symbol.localeCompare(b.symbol));
}

export async function getPublicAgentBadges(profile: AgentProfile): Promise<AgentBadge[]> {
  if (!profile.sharedSymbols.length) return [];
  const selected = new Set(profile.sharedSymbols);
  // Fail closed on snapshot failures; the public view never falls back to private holdings.
  const available = await getAvailableAgentSymbols(profile.email, false).catch(() => []);
  return available.filter(({ symbol }) => selected.has(symbol));
}

async function changeAgentProfile(
  email: string, changes: ProfileChanges,
): Promise<{ profile: AgentProfile; previousAvatar: string | null }> {
  const name = changes.name === undefined ? undefined : parseName(changes.name);
  for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt++) {
    const current = await getReadyOwnerRecord(email);
    const key = recordKey(current.value.id);
    if (name && name.handle !== current.value.handle) {
      const pending = { ...name, changes };
      if (!(await writeJson(key, { ...current.value, pending }, current.etag))) continue;
      // Re-read the version written above. Another owner request may already have completed it.
      for (let finish = 0; finish < MAX_ATTEMPTS; finish++) {
        const saved = await readJson<StoredProfile>(key);
        if (saved?.value.pending?.handle === name.handle) {
          if (await finishPending(saved)) continue;
        } else if (saved && (saved.value.handle === name.handle || saved.value.aliases.includes(name.handle))) {
          return { profile: materialize(saved.value), previousAvatar: current.value.avatarVersion };
        }
        throw new AgentProfileError(409, 'That profile link is already in use.');
      }
      break;
    }
    const next = { ...current.value, ...changes, ...(name ? { name: name.name } : {}) };
    if (await writeJson(key, next, current.etag)) {
      return { profile: materialize(next), previousAvatar: current.value.avatarVersion };
    }
  }
  throw new AgentProfileError(503, 'Your profile changed while saving. Please try again.');
}

export async function updateAgentProfile(email: string, patch: AgentProfilePatch): Promise<AgentProfile> {
  const { name, sharedSymbols, publishingEnabled } = patch;
  const changes: AgentProfilePatch = {};
  if (name !== undefined) changes.name = name;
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

export async function updateAgentAvatar(email: string, version: string | null) {
  if (version !== null && !ID.test(version)) throw new AgentProfileError(400, 'Invalid photo version.');
  return changeAgentProfile(email, { avatarVersion: version });
}
