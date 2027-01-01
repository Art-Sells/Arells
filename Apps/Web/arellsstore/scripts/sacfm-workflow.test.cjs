const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const ts = require('typescript');
const { make, publish, REVISION, DEFAULT_FINISHED_REVISION } = require('./make-sacfm-video.cjs');
const { joinPhoneClips } = require('./sacfm-video-stream.cjs');

const playbackPath = path.resolve(__dirname, '../src/lib/sacfmPlayback.ts');
const playback = new (require('node:module').Module)(playbackPath);
playback.filename = playbackPath;
playback._compile(ts.transpileModule(fs.readFileSync(playbackPath, 'utf8'), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, esModuleInterop: true },
  fileName: playbackPath,
}).outputText, playbackPath);

const id = 'fa9c5148de48554b2e7f88524ff80b37';
const prefix = 'ACF/SACFM/';
const soundtrack = `${prefix}assets/season-one/TheHumanStories-opening.flac`;
const staged = (revision, name) => `${prefix}${id}/renders/${revision}/${name}`;
const raw = (name) => staged(REVISION, name);
const finished = (name) => staged(DEFAULT_FINISHED_REVISION, name);

function ffmpeg(args, input) {
  const result = spawnSync('ffmpeg', ['-nostdin', '-v', 'error', ...args], { input, maxBuffer: 8 << 20 });
  assert.equal(result.status, 0, String(result.stderr));
  return result.stdout;
}

function fakeServer(objects) {
  return {
    ...playback.exports,
    SACFM_PREFIX: prefix,
    s3BucketNameOrThrow: () => 'test',
    isMissingS3Object: (error) => error.statusCode === 404,
    readPublicSavedThread: () => assert.fail('A retry must not draft or render again.'),
    getServerS3: () => ({
      getObject: ({ Key }) => ({ promise: async () => {
        if (!objects.has(Key)) throw Object.assign(new Error('Missing object'), { statusCode: 404 });
        return { Body: objects.get(Key) };
      } }),
      putObject: ({ Key, Body, IfNoneMatch }) => ({ promise: async () => {
        assert.ok(Key.startsWith(`${prefix}${id}/renders/`), 'Only private staging writes are allowed in this test.');
        if (IfNoneMatch === '*' && objects.has(Key)) throw Object.assign(new Error('Object exists'), { statusCode: 412 });
        objects.set(Key, Buffer.from(Body));
      } }),
    }),
  };
}

test('make requires the shared Season One music before starting work, and publish will not use raw staging', async () => {
  const server = fakeServer(new Map([[raw('video.mp4'), Buffer.from('raw')]]));
  await assert.rejects(make(server), /default Season One soundtrack is missing/);
  await assert.rejects(publish(server), /No finished cut is ready/);
});

test('make automatically finishes the staged source, offsets its word cues once and preserves reviews on retry', { timeout: 30_000 }, async (t) => {
  if (spawnSync('ffmpeg', ['-version']).error || spawnSync('ffprobe', ['-version']).error) {
    t.skip('ffmpeg and ffprobe are not installed');
    return;
  }
  const source = ffmpeg([
    '-f', 'lavfi', '-i', 'testsrc2=s=160x90:r=24:d=6',
    '-f', 'lavfi', '-i', 'sine=frequency=1100:sample_rate=48000:duration=6',
    '-c:v', 'libx264', '-c:a', 'aac', '-movflags', '+empty_moov+frag_keyframe', '-f', 'mp4', 'pipe:1',
  ]);
  const music = ffmpeg([
    '-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=48000:duration=6.5',
    '-c:a', 'flac', '-f', 'flac', 'pipe:1',
  ]);
  const dialogueCues = [
    { start: 1, end: 2, speaker: 'poster', text: 'Hello there.', wordStarts: [1, 1.5] },
    { start: 3, end: 4, speaker: 'responder', text: 'Hi again.', wordStarts: [3, 3.5] },
  ];
  const objects = new Map([
    [soundtrack, music], [raw('video.mp4'), source],
    [raw('conversation.json'), Buffer.from(JSON.stringify({ id, revision: REVISION, dialogueCues }))],
  ]);
  const server = fakeServer(objects);
  await make(server);
  const metadata = JSON.parse(objects.get(finished('conversation.json')));
  assert.equal(metadata.revision, DEFAULT_FINISHED_REVISION);
  assert.deepEqual(metadata.finishing.titleCards.date, ['SEASON ONE']);
  assert.equal(metadata.finishing.soundtrack, 'TheHumanStories.wav');
  assert.deepEqual(metadata.dialogueCues, playback.exports.offsetSacfmDialogueCues(dialogueCues, 4.5));

  const key = finished('conversation.json');
  const { dialogueCues: reviewed, ...unreviewed } = metadata;
  objects.set(key, Buffer.from(JSON.stringify(unreviewed)));
  await assert.rejects(publish(server), /Stage the reviewed dialogue timing/);

  const review = Buffer.from(JSON.stringify({ ...metadata, dialogueCues: reviewed.map((cue) => ({ ...cue, end: cue.end + .1 })) }));
  objects.set(key, review);
  const video = objects.get(finished('video.mp4'));
  objects.delete(soundtrack);
  await make(server);
  assert.equal(objects.get(key), review);
  assert.equal(objects.get(finished('video.mp4')), video);
});

test('new Seedance joins fill the canvas without adding side bars', { timeout: 30_000 }, async (t) => {
  if (spawnSync('ffmpeg', ['-version']).error) {
    t.skip('ffmpeg is not installed');
    return;
  }
  const clip = ffmpeg([
    '-f', 'lavfi', '-i', 'color=white:s=864x496:r=24:d=1',
    '-f', 'lavfi', '-i', 'sine=frequency=1100:sample_rate=48000:duration=1',
    '-c:v', 'libx264', '-c:a', 'aac', '-movflags', '+empty_moov+frag_keyframe', '-f', 'mp4', 'pipe:1',
  ]);
  const video = await joinPhoneClips([clip, clip], { fillFrame: true });
  const frames = ffmpeg(['-i', 'pipe:0', '-vf', 'fps=1,format=gray', '-frames:v', '2', '-f', 'rawvideo', 'pipe:1'], video);
  const frameSize = 864 * 486;
  assert.equal(frames.length, 2 * frameSize);
  for (const offset of [0, frameSize]) {
    const row = offset + 243 * 864;
    assert.ok(frames[row] > 240 && frames[row + 863] > 240, 'both edges must show the source picture');
  }
});
