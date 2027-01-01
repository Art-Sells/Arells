/**
 * Turn one agent conversation into a single talking video. Run from Apps/Web/arellsstore:
 *   node scripts/make-sacfm-video.cjs check      checks evidence without calling either generation API
 *   node scripts/make-sacfm-video.cjs draft      generates and stages only the unpublished agent dialogue
 *   node scripts/make-sacfm-video.cjs make       stages a Seedance cut with the Season One title and opening music
 *   node scripts/make-sacfm-video.cjs publish    serves the finished, captioned cut on /SACFMtest
 *   node scripts/make-sacfm-video.cjs install-soundtrack <TheHumanStories.wav>  seeds the shared soundtrack once per bucket
 *   node scripts/make-sacfm-video.cjs score <soundtrack.wav> [--reuse-repaired|--reuse-v3|--reuse-v4|--reuse-v5|--reuse-v6|--reuse-v7|--reuse-v8]   finishes a historical cut without AI
 *   node scripts/make-sacfm-video.cjs publish-score [--reuse-repaired|--reuse-v3|--reuse-v4|--reuse-v5|--reuse-v6|--reuse-v7|--reuse-v8]            serves the corresponding historical cut
 *   node scripts/make-sacfm-video.cjs smooth | publish-smooth  stages or serves the audio-only repair of the reviewed Season One cut
 *   node scripts/make-sacfm-video.cjs repair-fade | publish-fade-repair  stages or serves the reviewed Seedance join repair
 *   node scripts/make-sacfm-video.cjs captions <reviewed-cues.json> [revision]  adds word timings (finished timeline by default)
 * No clips, output videos, or render job files are written to local disk.
 */
const { randomUUID } = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { loadEnvConfig } = require('@next/env');
const sharp = require('sharp');
const ts = require('typescript');
const { verifiedSacfmFacts, draftSacfmDialogue, readOrStageSacfmDialogue } = require('./sacfm-dialogue.cjs');
const { phoneCallPrompts } = require('./sacfm-phone-prompt.cjs');
const { joinPhoneClips } = require('./sacfm-video-stream.cjs');
const { finishSacfmVideo, inspectVideo } = require('./sacfm-video-finish.cjs');
const { defaultSacfmSoundtrack, installSacfmSoundtrack } = require('./sacfm-soundtrack.cjs');
const { smoothSacfmAudio } = require('./sacfm-video-smooth.cjs');

const API = 'https://genmagic.co/api/v1/videos';
const MODEL = 'bytedance/seedance-2.0-mini';
const CLIP_SECONDS = 15;
const POLL_LIMIT_MS = 15 * 60_000;
const LEGACY_REVISION = 'phone-conversation-v3';
const OPENING_REVISION = 'phone-conversation-v4';
const CLOSING_ONLY_REVISION = 'phone-conversation-v5';
const REVISION = 'phone-conversation-v14-seedance';
const FADED_REVISION = 'phone-conversation-v13-seedance';
const FADE_REPAIR = `${FADED_REVISION}-join-v1`;
const FADE_REPAIR_END = 14.5;
const sourceRevisionFor = (option) => {
  if (option === undefined) return FADED_REVISION;
  if (option === '--reuse-repaired') return FADE_REPAIR;
  if (option === '--reuse-v3') return LEGACY_REVISION;
  if (option === '--reuse-v4') return OPENING_REVISION;
  if (option === '--reuse-v5') return CLOSING_ONLY_REVISION;
  if (option === '--reuse-v6') return 'phone-conversation-v6';
  if (option === '--reuse-v7') return 'phone-conversation-v7';
  if (option === '--reuse-v8') return 'phone-conversation-v8';
};
const scoredRevision = (sourceRevision) => `${sourceRevision}-season-one-score-v1`;
const DEFAULT_FINISHED_REVISION = scoredRevision(REVISION);
const FADE_REPAIR_SCORE = scoredRevision(FADE_REPAIR);
// Both v4 and v5 have speech-free handles at the file join. This is separate from the pause rendered inside v5.
const JOIN_REACTION_BEAT = { tailStart: 14.75, headLength: 0.25, extraSeconds: 0.25 };
const REVIEWED_SCORE = scoredRevision(CLOSING_ONLY_REVISION);
const ROOM_TONE_MIX = 'room-tone-v1';
const ROOM_TONE_STAGE = `${REVIEWED_SCORE}-${ROOM_TONE_MIX}`;
// Reviewed against the finished cut: three in-clip cuts and the padded join around 19.92s.
const ROOM_TONE_SEAMS = [
  { start: 12.09, end: 12.24, handle: .065 },
  { start: 19.57, end: 20.23, handle: .16 },
  { start: 22.30, end: 22.44, handle: .04 },
  { start: 31.13, end: 31.29, handle: .065 },
];

const agent = (id, name) => ({
  id, author: { handle: `market-${id}`, name, avatarUrl: `/api/public-portfolio-avatar?id=${id}&v=2` },
});
const A = agent('gibbous-7', 'Gibbous-7');
const B = agent('canopy-14', 'Canopy-14');

const CONVERSATION = {
  id: 'fa9c5148de48554b2e7f88524ff80b37',
  poster: A.author,
  responder: B.author,
  setting: 'Phone call: outside a school, and on old stone steps',
};

function loadServer() {
  require.extensions['.ts'] = (module, filename) => {
    const { outputText } = ts.transpileModule(fs.readFileSync(filename, 'utf8'), {
      compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true },
      fileName: filename,
    });
    module._compile(outputText, filename);
  };
  return {
    ...require('../src/lib/server/awsS3.ts'),
    ...require('../src/lib/server/s3Bucket.ts'),
    ...require('../src/lib/server/sacfm.ts'),
    ...require('../src/lib/sacfmPlayback.ts'),
    ...require('../src/lib/server/agentConversationFacts.ts'),
    ...require('../src/lib/server/agentFeedText.ts'),
    ...require('../src/lib/server/publicPortfolioFeedEvidence.ts'),
    ...require('../src/lib/server/publicPortfolioFeedStore.ts'),
    ...require('../src/lib/server/publicPortfolios/avatars.ts'),
  };
}

async function api(url, options = {}) {
  const response = await fetch(url, {
    ...options,
    headers: { Authorization: `Bearer ${process.env.GENMAGIC_API_KEY}`, 'Content-Type': 'application/json', ...options.headers },
  });
  const body = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(`GenMagic ${response.status}: ${JSON.stringify(body.error ?? body)}`);
  return body;
}

async function portrait(server, id) {
  const image = await server.readPublicPortfolioAvatar(id);
  if (!image) throw new Error(`No portrait for ${id}`);
  const jpeg = await sharp(image).resize(1024, 1024, { kernel: 'lanczos3' }).jpeg({ quality: 92 }).toBuffer();
  return `data:image/jpeg;base64,${jpeg.toString('base64')}`;
}

function remoteFiles(server) {
  const Bucket = server.s3BucketNameOrThrow();
  const root = `${server.SACFM_PREFIX}${CONVERSATION.id}/`;
  const args = (name) => ({ Bucket, Key: root + name });
  const s3 = server.getServerS3();
  return {
    link(name) {
      return server.getServerS3SignedGetUrl({ key: root + name, responseContentType: 'video/mp4' });
    },
    async read(name) {
      try {
        const { Body } = await s3.getObject(args(name)).promise();
        return Buffer.isBuffer(Body) ? Body : null;
      } catch (error) {
        if (server.isMissingS3Object(error)) return null;
        throw error;
      }
    },
    put(name, Body, extra = {}) {
      return s3.putObject({
        ...args(name), Body, ContentType: name.endsWith('.mp4') ? 'video/mp4' : 'application/json', ...extra,
      }).promise();
    },
  };
}

const staging = (name, revision = REVISION) => `renders/${revision}/${name}`;
const joinRawClips = (remote, revision, options) =>
  joinPhoneClips([
    remote.link(staging('clip-1.mp4', revision === CLOSING_ONLY_REVISION ? OPENING_REVISION : revision)),
    remote.link(staging('clip-2.mp4', revision)),
  ], options);
const parse = (buffer) => buffer ? JSON.parse(buffer.toString('utf8')) : null;

// Staging is append-only for new cuts so a retried make cannot replace reviewed captions.
async function putOnce(remote, key, data, verifyBytes = false) {
  try {
    await remote.put(key, data, { IfNoneMatch: '*' });
  } catch (error) {
    if (error.statusCode !== 412 && error.statusCode !== 409) throw error;
    const saved = await remote.read(key);
    if (!saved?.length || (verifyBytes && !saved.equals(data))) {
      throw new Error(`Conflicting staged media at ${key}.`);
    }
  }
}

async function readStagedCut(remote, revision) {
  const original = parse(await remote.read(staging('conversation.json', revision)));
  if (!original) return null;
  const source = await remote.read(staging('video.mp4', revision));
  if (original.revision !== revision || original.id !== CONVERSATION.id || !source?.length) {
    throw new Error(`Incomplete staged cut for ${revision}.`);
  }
  return { original, source };
}

/** S3 keeps the idempotency key before the paid request; interrupted calls can reuse it. */
async function makeClip(remote, clip, prompt, references) {
  const statePath = staging(`clip-${clip}.json`);
  const videoPath = staging(`clip-${clip}.mp4`);
  let state = parse(await remote.read(statePath));
  if (!state) {
    state = { requestId: randomUUID(), prompt };
    try {
      await remote.put(statePath, JSON.stringify(state), { IfNoneMatch: '*' });
    } catch (error) {
      if (error.statusCode !== 412 && error.statusCode !== 409) throw error;
      state = parse(await remote.read(statePath));
      if (!state) throw new Error(`Clip ${clip} reservation was not available. Retry "make".`);
    }
  }
  if (state.prompt !== prompt) throw new Error(`Clip ${clip} already belongs to different dialogue. Use a new render revision.`);
  if (state.failed) throw new Error(`Clip ${clip} already failed. No automatic paid retry.`);
  const saved = await remote.read(videoPath);
  if (saved && state.id && Number.isFinite(state.costCents)) return { video: saved, costCents: state.costCents };
  if (!state.id) {
    const started = await api(API, {
      method: 'POST',
      headers: { 'Idempotency-Key': state.requestId },
      body: JSON.stringify({
        model: MODEL, prompt, references, voices: ['man', 'woman'], duration: CLIP_SECONDS,
        resolution: '480p', aspect_ratio: '16:9', generate_audio: true, exact_text: false,
      }),
    });
    if (!started.id) throw new Error(`Clip ${clip} did not return a job ID.`);
    state.id = started.id;
    await remote.put(statePath, JSON.stringify(state));
    console.log(`Clip ${clip} started: ${state.id}`);
  }

  const deadline = Date.now() + POLL_LIMIT_MS;
  while (Date.now() < deadline) {
    const status = await api(`${API}/${state.id}?wait=60`);
    if (status.status === 'failed') {
      await remote.put(statePath, JSON.stringify({ ...state, failed: true }));
      throw new Error(`Clip ${clip} failed: ${JSON.stringify(status.error)}`);
    }
    if (status.status === 'completed') {
      const response = await fetch(status.url);
      if (!response.ok) throw new Error(`Clip ${clip} download failed: ${response.status}`);
      const video = Buffer.from(await response.arrayBuffer());
      const costCents = typeof status.cost_cents === 'number' ? status.cost_cents : 0;
      await remote.put(videoPath, video);
      await remote.put(statePath, JSON.stringify({ ...state, costCents }));
      console.log(`Clip ${clip} done in S3`);
      return { video, costCents };
    }
    await new Promise((resolve) => setTimeout(resolve, 3_000));
  }
  throw new Error(`Clip ${clip} is still being made. Run the same command again to keep waiting.`);
}

async function readVerifiedFacts(server) {
  const thread = await server.readPublicSavedThread(CONVERSATION.id, Date.now() + 10_000);
  return verifiedSacfmFacts(server, thread, A.author.handle, B.author.handle);
}

// Each render revision starts with a fresh draft, then reuses that validated draft on retries.
const stageDialogue = (server, remote, facts) =>
  readOrStageSacfmDialogue(remote, staging('dialogue.json'), () => draftSacfmDialogue(server, facts));

async function make(server) {
  const remote = remoteFiles(server);
  if (await readStagedCut(remote, DEFAULT_FINISHED_REVISION)) {
    console.log(`Season One cut already staged: ${DEFAULT_FINISHED_REVISION}`);
    return;
  }
  const music = await defaultSacfmSoundtrack(server);
  const staged = await readStagedCut(remote, REVISION) ?? await makeRawCut(server, remote);
  await stageFinishedCut(server, remote, staged, music, { keepsTimeline: true, createOnly: true });
}

async function makeRawCut(server, remote) {
  if (!process.env.GENMAGIC_API_KEY) throw new Error('Set GENMAGIC_API_KEY in .env.');
  const facts = await readVerifiedFacts(server);
  const { createdAt, trade } = facts;
  const dialogue = await stageDialogue(server, remote, facts);
  const prompts = phoneCallPrompts(dialogue);
  const references = await Promise.all([A, B].map(({ id }) => portrait(server, id)));
  const clips = await Promise.allSettled(prompts.map((prompt, index) => makeClip(remote, index + 1, prompt, references)));
  const failed = clips.find(({ status }) => status === 'rejected');
  if (failed) throw failed.reason;
  const video = await joinRawClips(remote, REVISION, { fillFrame: true });
  const lines = [dialogue.opener, dialogue.response, dialogue.question, dialogue.decision, `${dialogue.thanks} ${dialogue.humanClosing}`]
    .map((text, index) => ({ handle: (index % 2 ? B : A).author.handle, text }));
  const costCents = clips.reduce((total, { value }) => total + value.costCents, 0);
  const original = { ...CONVERSATION, createdAt, trade, lines, costCents, revision: REVISION };
  await putOnce(remote, staging('video.mp4'), video, true);
  await putOnce(remote, staging('conversation.json'), JSON.stringify(original, null, 2));
  console.log('Joined test video saved to the private S3 staging folder.');
  console.log(`GenMagic reported ${costCents} cents for the two clips.`);
  return { original, source: video };
}

async function score(server, soundtrackPath, sourceRevision) {
  const remote = remoteFiles(server);
  const music = path.resolve(soundtrackPath);
  if (!fs.statSync(music).isFile()) throw new Error('Provide the existing soundtrack file.');
  const original = parse(await remote.read(staging('conversation.json', sourceRevision)));
  if (original?.revision !== sourceRevision || original.id !== CONVERSATION.id) {
    throw new Error('The original conversation cut is not available in S3.');
  }
  const reactionBeat = [OPENING_REVISION, CLOSING_ONLY_REVISION].includes(sourceRevision) ? JOIN_REACTION_BEAT : undefined;
  const source = sourceRevision === FADE_REPAIR
    ? await remote.read(staging('video.mp4', sourceRevision))
    : await joinRawClips(remote, sourceRevision, { reactionBeat });
  if (!source?.length) throw new Error('The source video is not available in S3.');
  await stageFinishedCut(server, remote, { original, source }, { input: music, name: path.basename(music) }, {
    keepsTimeline: sourceRevision === FADE_REPAIR,
  });
}

async function stageFinishedCut(server, remote, { original, source }, music, { keepsTimeline, createOnly }) {
  const { video, duration, introSeconds, titleCards, audioGainDb } = await finishSacfmVideo(source, music.input);
  const actual = validateCut(video, duration);
  const revision = scoredRevision(original.revision);
  const { dialogueCues: rawTiming, ...sourceMetadata } = original;
  // Only carry timings forward if this is the same media with an opening added.
  const dialogueCues = keepsTimeline && server.validSacfmDialogueCues(rawTiming, duration - introSeconds)
    ? server.offsetSacfmDialogueCues(rawTiming, introSeconds)
    : undefined;
  if (original.revision === FADE_REPAIR && !server.validSacfmDialogueCues(dialogueCues, duration)) {
    throw new Error('The repaired video needs its reviewed caption timings before scoring.');
  }
  const metadata = JSON.stringify({
    ...sourceMetadata,
    revision,
    dialogueCues,
    finishing: { duration, titleCards, audioGainDb, soundtrack: music.name },
  }, null, 2);
  const videoKey = staging('video.mp4', revision);
  const metadataKey = staging('conversation.json', revision);
  if (createOnly) {
    await putOnce(remote, videoKey, video, true);
    await putOnce(remote, metadataKey, metadata);
  } else {
    await remote.put(videoKey, video);
    await remote.put(metadataKey, metadata);
  }
  console.log(`Staged the ${actual.toFixed(2)}s Season One cut with opening music in private S3: ${revision}`);
}

async function smooth(server) {
  const remote = remoteFiles(server);
  const [source, metadata] = await Promise.all([
    remote.read(staging('video.mp4', REVIEWED_SCORE)),
    remote.read(staging('conversation.json', REVIEWED_SCORE)),
  ]);
  const original = parse(metadata);
  if (!source?.length || original?.revision !== REVIEWED_SCORE || original.id !== CONVERSATION.id) {
    throw new Error('The reviewed Season One cut is not available in S3.');
  }
  const video = await smoothSacfmAudio(source, ROOM_TONE_SEAMS);
  validateCut(video, original.finishing?.duration);
  await remote.put(staging('video.mp4', ROOM_TONE_STAGE), video);
  await remote.put(staging('conversation.json', ROOM_TONE_STAGE), JSON.stringify({
    ...original,
    finishing: { ...original.finishing, audioMix: ROOM_TONE_MIX },
  }, null, 2));
  console.log('Staged the audio-only room-tone mix in private S3. The video frames and timecodes are unchanged.');
}

async function repairFade(server) {
  const remote = remoteFiles(server);
  const metadata = parse(await remote.read(staging('conversation.json', FADED_REVISION)));
  if (metadata?.revision !== FADED_REVISION || metadata.id !== CONVERSATION.id) {
    throw new Error('The reviewed Seedance cut is missing.');
  }
  const video = await joinRawClips(remote, FADED_REVISION, { firstClipEnd: FADE_REPAIR_END });
  const duration = validateCut(video, FADE_REPAIR_END + CLIP_SECONDS);
  const { dialogueCues: _oldTiming, ...sourceMetadata } = metadata;
  await remote.put(staging('video.mp4', FADE_REPAIR), video);
  await remote.put(staging('conversation.json', FADE_REPAIR), JSON.stringify({
    ...sourceMetadata, revision: FADE_REPAIR, finishing: { duration },
  }, null, 2));
  console.log(`Staged the ${duration.toFixed(2)}s join repair. No new AI render.`);
}

async function stageCaptions(server, filename, revision = DEFAULT_FINISHED_REVISION) {
  if (!/^[a-z0-9-]+$/.test(revision)) throw new Error('Invalid render revision.');
  const remote = remoteFiles(server);
  const key = staging('conversation.json', revision);
  const [video, metadata] = await Promise.all([remote.read(staging('video.mp4', revision)), remote.read(key).then(parse)]);
  if (!video?.length || metadata?.revision !== revision || metadata.id !== CONVERSATION.id) {
    throw new Error('The caption timing must belong to a staged video.');
  }
  const dialogueCues = JSON.parse(fs.readFileSync(filename, 'utf8'));
  if (!server.validSacfmDialogueCues(dialogueCues, inspectVideo(video).duration)) {
    throw new Error('Invalid word timestamps or missing dialogue for one of the speakers.');
  }
  await remote.put(key, JSON.stringify({ ...metadata, dialogueCues }, null, 2));
  console.log(`Staged ${dialogueCues.length} reviewed dialogue cues for ${revision}.`);
}

function validateCut(video, expectedDuration) {
  const { picture, sound, duration } = inspectVideo(video);
  const complete = (stream) => Math.abs(Number(stream?.duration) - expectedDuration) <= 0.6;
  if (picture?.codec_name !== 'h264' || picture.width !== 864 || picture.height !== 486 ||
      sound?.codec_name !== 'aac' || !complete(picture) || !complete(sound)) {
    throw new Error('The staged video did not contain the expected complete picture and sound.');
  }
  return duration;
}

async function publish(server, revision = DEFAULT_FINISHED_REVISION, audioMix) {
  const remote = remoteFiles(server);
  const rendered = audioMix ? `${revision}-${audioMix}` : revision;
  const [video, metadata] = await Promise.all([
    remote.read(staging('video.mp4', rendered)),
    remote.read(staging('conversation.json', rendered)),
  ]);
  if (!video?.length || !metadata?.length) throw new Error(`No finished cut is ready in S3 for ${rendered}.`);
  const expected = parse(metadata);
  if (expected?.revision !== revision || expected.id !== CONVERSATION.id) throw new Error('Unexpected staged transcript.');
  if (audioMix && (expected.finishing?.audioMix !== audioMix ||
      parse(await remote.read('conversation.json'))?.revision !== revision)) {
    throw new Error('The audio-only repair does not match the currently published cut.');
  }
  if (revision === FADE_REPAIR &&
      ![FADED_REVISION, FADE_REPAIR].includes(parse(await remote.read('conversation.json'))?.revision)) {
    throw new Error('The join repair does not match the currently published cut.');
  }
  if (revision === FADE_REPAIR_SCORE &&
      ![FADE_REPAIR, FADE_REPAIR_SCORE].includes(parse(await remote.read('conversation.json'))?.revision)) {
    throw new Error('The scored join repair does not match the currently published cut.');
  }
  const duration = validateCut(video, expected.finishing?.duration);
  if ([DEFAULT_FINISHED_REVISION, scoredRevision(FADED_REVISION), FADE_REPAIR, FADE_REPAIR_SCORE].includes(revision) &&
      !server.validSacfmDialogueCues(expected.dialogueCues, duration)) {
    throw new Error('Stage the reviewed dialogue timing for this cut before publishing.');
  }
  // The page finds videos by conversation.json, so the video goes first.
  await remote.put('video.mp4', video);
  await remote.put('conversation.json', metadata);
  const listing = await server.readSacfmVideos();
  const published = listing.find(({ id }) => id === CONVERSATION.id);
  if (!published || published.revision !== revision ||
      JSON.stringify(published.lines) !== JSON.stringify(expected.lines) ||
      JSON.stringify(published.dialogueCues) !== JSON.stringify(expected.dialogueCues) ||
      JSON.stringify(published.finishing) !== JSON.stringify(expected.finishing)) {
    throw new Error('The saved video, dialogue, or finishing metadata did not match the SACFM test listing.');
  }
  const response = await fetch(published.videoUrl);
  if (!response.ok || !video.equals(Buffer.from(await response.arrayBuffer()))) {
    throw new Error('The SACFM playback link did not return the uploaded video.');
  }
  const range = await fetch(published.videoUrl, { headers: { Range: 'bytes=0-31' } });
  if (range.status !== 206 || !video.subarray(0, 32).equals(Buffer.from(await range.arrayBuffer()))) {
    throw new Error('The SACFM playback link did not honor a byte-range request.');
  }
  console.log(`Saved and verified ${server.SACFM_PREFIX}${CONVERSATION.id}/video.mp4 (${duration.toFixed(2)}s, ${video.length} bytes)`);
}

async function main() {
  loadEnvConfig(process.cwd());
  if (process.argv.length === 3 && process.argv[2] === 'check') {
    console.log('Verified the source facts from the original feed record:', await readVerifiedFacts(loadServer()));
    return;
  }
  if (process.argv.length === 3 && process.argv[2] === 'draft') {
    const server = loadServer();
    const facts = await readVerifiedFacts(server);
    const dialogue = await stageDialogue(server, remoteFiles(server), facts);
    console.log('Private dialogue from the main agent prompt. No video jobs submitted:', dialogue);
    return;
  }
  if (process.argv.length === 3 && process.argv[2] === 'make') return make(loadServer());
  if (process.argv.length === 3 && process.argv[2] === 'publish') return publish(loadServer());
  if (process.argv.length === 4 && process.argv[2] === 'install-soundtrack') {
    console.log('Default Season One soundtrack is ready in private S3:', await installSacfmSoundtrack(loadServer(), process.argv[3]));
    return;
  }
  if (process.argv[2] === 'score' && process.argv[3] && process.argv.length <= 5 && sourceRevisionFor(process.argv[4])) {
    return score(loadServer(), process.argv[3], sourceRevisionFor(process.argv[4]));
  }
  if (process.argv[2] === 'publish-score' && process.argv.length <= 4 && sourceRevisionFor(process.argv[3])) {
    return publish(loadServer(), scoredRevision(sourceRevisionFor(process.argv[3])));
  }
  if (process.argv.length === 3 && process.argv[2] === 'smooth') return smooth(loadServer());
  if (process.argv.length === 3 && process.argv[2] === 'publish-smooth') return publish(loadServer(), REVIEWED_SCORE, ROOM_TONE_MIX);
  if (process.argv.length === 3 && process.argv[2] === 'repair-fade') return repairFade(loadServer());
  if (process.argv.length === 3 && process.argv[2] === 'publish-fade-repair') return publish(loadServer(), FADE_REPAIR);
  if (process.argv[2] === 'captions' && process.argv[3] && process.argv.length <= 5) {
    return stageCaptions(loadServer(), process.argv[3], process.argv[4]);
  }
  throw new Error('See the command usage at the top of this script.');
}

if (require.main === module) {
  main().catch((error) => {
    console.error('[sacfm]', error.message);
    process.exitCode = 1;
  });
}

module.exports = { make, publish, REVISION, DEFAULT_FINISHED_REVISION };
