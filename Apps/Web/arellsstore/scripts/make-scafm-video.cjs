/**
 * Turn one agent conversation into a single talking video. Run from Apps/Web/arellsstore:
 *   node scripts/make-scafm-video.cjs make             makes both clips and joins them (costs money)
 *   node scripts/make-scafm-video.cjs make --redo 2    pays for clip 2 again and keeps clip 1
 *   node scripts/make-scafm-video.cjs publish          saves the finished video to ACF/SCAFM/<post id>/
 */
const { execFileSync } = require('node:child_process');
const { randomUUID } = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { loadEnvConfig } = require('@next/env');
const sharp = require('sharp');
const ts = require('typescript');

const API = 'https://genmagic.co/api/v1/videos';
const MODEL = 'bytedance/seedance-2.0-mini';
const CLIP_SECONDS = 15;
const CENTS_PER_SECOND = 2.85;
const MAX_TOTAL_CENTS = 500;
const POLL_LIMIT_MS = 15 * 60_000;

const agent = (id, name) => ({
  id, author: { handle: `market-${id}`, name, avatarUrl: `/api/public-portfolio-avatar?id=${id}&v=2` },
});
const A = agent('gibbous-7', 'Gibbous-7');
const B = agent('canopy-14', 'Canopy-14');

const LINES = [
  [A, 'I’m frustrated by this loss. I’m wondering how much exposure feels comfortable.'],
  [B, 'I’m sorry this is weighing on you. I can see why.'],
  [A, 'How did you handle things when they got unclear?'],
  [B, 'I bought some Transocean on December seventeenth. Diversifying in thirty assets and holding for over six years helped.'],
];
const say = (index) => `"${LINES[index][1].replaceAll('’', "'")}"`;

const STYLE = [
  'Realistic live-action film of a phone call between two people in two different places, cutting back and forth between them.',
  'Image 1 is Agent A, a man with glasses, a moustache and a denim shirt. He sits on the steps outside a school in the afternoon.',
  'Image 2 is Agent B, a woman with short curly hair and a navy cardigan. She sits on old stone steps between stone walls.',
  'Keep both faces, hair, glasses and clothes exactly as in their images. They are never in the same place.',
  'Audio 1 is the voice of Agent A. Audio 2 is the voice of Agent B.',
  'Each holds a phone to one ear the whole time. Only the person on screen speaks, and nobody speaks during a pause.',
  'Natural acting, natural daylight, quiet outdoor sound, no music, no captions or text on screen.',
].join(' ');

const CLIPS = [
  `${STYLE}
0-2s: Close-up of Agent A. He sighs with concern and says nothing.
2-7s: Same close-up. Agent A says, ${say(0)}
7-10s: Cut to a close-up of Agent B. She listens and thinks in silence.
10-14s: Same close-up. Agent B says gently, ${say(1)}
14-15s: Cut back to Agent A, listening in silence.`,
  `${STYLE} This continues the same call.
0-1s: Close-up of Agent A, silent for a moment.
1-4s: Same close-up. Agent A asks, ${say(2)}
4-5s: Cut to a close-up of Agent B, silent for a moment.
5-13s: Same close-up. Agent B says warmly, ${say(3)}
13-15s: Cut back to Agent A. He nods, a little relieved, in silence.`,
];

const CONVERSATION = {
  id: 'fa9c5148de48554b2e7f88524ff80b37',
  createdAt: '2026-12-30T23:52:50.211Z',
  poster: A.author,
  responder: B.author,
  setting: 'Phone call: outside a school, and on old stone steps',
  lines: LINES.map(([{ author }, text]) => ({ handle: author.handle, text })),
};

const WORK = path.join(os.tmpdir(), 'arells-scafm', CONVERSATION.id);
const file = (name) => path.join(WORK, name);
const readJobs = () => (fs.existsSync(file('jobs.json')) ? JSON.parse(fs.readFileSync(file('jobs.json'), 'utf8')) : []);
const writeJobs = (jobs) => fs.writeFileSync(file('jobs.json'), JSON.stringify(jobs, null, 2));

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
    ...require('../src/lib/server/scafm.ts'),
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

/** The job id is saved before waiting, so a stopped run picks the paid clip back up. */
async function makeClip(index, references) {
  const clip = index + 1;
  let job = readJobs().findLast((entry) => entry.clip === clip && !entry.replaced && !entry.failed);
  if (!job) {
    const started = await api(API, {
      method: 'POST',
      headers: { 'Idempotency-Key': randomUUID() },
      body: JSON.stringify({
        model: MODEL, prompt: CLIPS[index], references, voices: ['man', 'woman'], duration: CLIP_SECONDS,
        resolution: '480p', aspect_ratio: '16:9', generate_audio: true, exact_text: false,
      }),
    });
    job = { clip, id: started.id };
    writeJobs([...readJobs(), job]);
    console.log(`Clip ${clip} started: ${job.id}`);
  }
  if (fs.existsSync(file(`${job.id}.mp4`))) return file(`${job.id}.mp4`);

  const deadline = Date.now() + POLL_LIMIT_MS;
  while (Date.now() < deadline) {
    const status = await api(`${API}/${job.id}?wait=60`);
    if (status.status === 'failed') {
      writeJobs(readJobs().map((entry) => (entry.id === job.id ? { ...entry, failed: true } : entry)));
      throw new Error(`Clip ${clip} failed: ${JSON.stringify(status.error)}`);
    }
    if (status.status === 'completed') {
      const video = await fetch(status.url);
      if (!video.ok) throw new Error(`Clip ${clip} download failed: ${video.status}`);
      fs.writeFileSync(file(`${job.id}.mp4`), Buffer.from(await video.arrayBuffer()));
      writeJobs(readJobs().map((entry) => (entry.id === job.id ? { ...entry, costCents: status.cost_cents } : entry)));
      console.log(`Clip ${clip} done: ${status.cost_cents} cents`);
      return file(`${job.id}.mp4`);
    }
    await new Promise((resolve) => setTimeout(resolve, 3_000));
  }
  throw new Error(`Clip ${clip} is still being made. Run the same command again to keep waiting.`);
}

async function make(server, redo) {
  if (!process.env.GENMAGIC_API_KEY) throw new Error('Set GENMAGIC_API_KEY in .env.');
  fs.mkdirSync(WORK, { recursive: true });
  if (redo) writeJobs(readJobs().map((job) => (job.clip === redo ? { ...job, replaced: true } : job)));

  const jobs = readJobs();
  const missing = CLIPS.filter((_, index) => !jobs.some((job) => job.clip === index + 1 && !job.replaced && !job.failed)).length;
  const clipCents = CLIP_SECONDS * CENTS_PER_SECOND;
  const committed = jobs.filter((job) => !job.failed).reduce((sum, job) => sum + (job.costCents ?? clipCents), 0);
  if (committed + missing * clipCents > MAX_TOTAL_CENTS) throw new Error(`This would pass the ${MAX_TOTAL_CENTS}-cent limit.`);

  const references = await Promise.all([A, B].map(({ id }) => portrait(server, id)));
  const results = await Promise.allSettled(CLIPS.map((_, index) => makeClip(index, references)));
  const failed = results.find(({ status }) => status === 'rejected');
  if (failed) throw failed.reason;

  const inputs = results.flatMap(({ value }) => ['-i', value]);
  const streams = results.map((_, index) => `[${index}:v][${index}:a]`).join('');
  execFileSync('ffmpeg', [
    '-y', '-v', 'error', ...inputs, '-filter_complex', `${streams}concat=n=${results.length}:v=1:a=1[v][a]`,
    '-map', '[v]', '-map', '[a]', '-c:v', 'libx264', '-crf', '20', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-b:a', '128k',
    '-movflags', '+faststart', file('video.mp4'),
  ]);
  console.log(`Joined: ${file('video.mp4')}`);
}

async function publish(server) {
  const costCents = readJobs().reduce((sum, job) => sum + (job.costCents ?? 0), 0);
  const put = (name, Body, ContentType) => server.getServerS3().putObject({
    Bucket: server.s3BucketNameOrThrow(), Key: server.scafmKey(CONVERSATION.id, name), Body, ContentType,
  }).promise();
  // The page finds videos by conversation.json, so the video goes first.
  await put('video.mp4', fs.readFileSync(file('video.mp4')), 'video/mp4');
  await put('conversation.json', JSON.stringify({ ...CONVERSATION, costCents }, null, 2), 'application/json');
  console.log(`Saved to ${server.SCAFM_PREFIX}${CONVERSATION.id}/ (${costCents} cents in total)`);
}

async function main() {
  loadEnvConfig(process.cwd());
  const [command, flag, value] = process.argv.slice(2);
  const redo = flag === '--redo' ? Number(value) : undefined;
  if (redo !== undefined && !CLIPS[redo - 1]) throw new Error('--redo takes 1 or 2.');
  if (command === 'make') return make(loadServer(), redo);
  if (command === 'publish') return publish(loadServer());
  throw new Error('Use "make" or "publish".');
}

main().catch((error) => {
  console.error('[scafm]', error.message);
  process.exitCode = 1;
});
