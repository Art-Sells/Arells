const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const test = require('node:test');
const { finishSacfmVideo, inspectVideo } = require('./sacfm-video-finish.cjs');

test('SACFM uses one 4.5-second title card and fades the music away as the scene begins', { timeout: 30_000 }, async (t) => {
  if (spawnSync('ffmpeg', ['-version']).error || spawnSync('ffprobe', ['-version']).error) {
    t.skip('ffmpeg and ffprobe are not installed');
    return;
  }
  const ffmpeg = (args, input) => {
    const result = spawnSync('ffmpeg', ['-hide_banner', '-v', 'error', ...args], { input, maxBuffer: 8 * 1024 * 1024 });
    assert.equal(result.status, 0, String(result.stderr));
    return result.stdout;
  };
  const source = ffmpeg([
    '-f', 'lavfi', '-i', "nullsrc=s=320x180:r=24:d=28,geq=lum='if(between(X,15+mod(N,260),45+mod(N,260)),220,48)':cb=128:cr=128",
    '-f', 'lavfi', '-i', 'sine=frequency=1100:sample_rate=48000:duration=28',
    '-c:v', 'libx264', '-c:a', 'aac', '-movflags', '+empty_moov+frag_keyframe', '-f', 'mp4', 'pipe:1',
  ]);
  const music = ffmpeg([
    '-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=48000:duration=40',
    '-c:a', 'flac', '-f', 'flac', 'pipe:1',
  ]);
  const mixed = await finishSacfmVideo(source, music);
  assert.equal(mixed.introSeconds, 4.5);
  const probe = inspectVideo(mixed.video);
  assert.equal(probe.picture.codec_name, 'h264');
  assert.equal(probe.sound.codec_name, 'aac');
  assert.ok(Math.abs(probe.duration - 32.5) < 0.1, '4.5 seconds of title followed by twenty-eight seconds of footage');
  const lastFrame = 32.5 * 24 - 1;
  const positions = [0, 24, 52, 84, 96, 108, 120, 144, 163, lastFrame - 40, lastFrame - 16, lastFrame];
  const frames = ffmpeg([
    '-i', 'pipe:0', '-vf', `select='${positions.map((frame) => `eq(n,${frame})`).join('+')}',scale=320:180,format=gray`,
    '-fps_mode', 'passthrough', '-f', 'rawvideo', 'pipe:1',
  ], mixed.video);
  const frameSize = 320 * 180;
  assert.equal(frames.length, positions.length * frameSize);
  const frame = (i) => frames.subarray(i * frameSize, (i + 1) * frameSize);
  const light = (buffer) => buffer.reduce((sum, pixel) => sum + pixel, 0);
  for (let i = 0; i <= 5; i++) assert.equal(light(frame(i)), 0, 'the page renders the titles over black');
  assert.deepEqual(mixed.titleCards, {
    date: ['SEASON ONE'], time: '', fadeSeconds: 2, holdSeconds: .5,
  });
  const stripeX = (i) => {
    const row = frame(i).subarray(90 * 320, 91 * 320);
    const threshold = (Math.min(...row) + Math.max(...row)) / 2;
    return row.findIndex((value) => value > threshold);
  };
  assert.ok(light(frame(6)) > 0 && light(frame(6)) < light(frame(7)) && light(frame(7)) < light(frame(8)));
  assert.ok(stripeX(7) - stripeX(6) > 18, 'source frames keep advancing during the fade-in');
  assert.ok(light(frame(9)) > light(frame(10)) && light(frame(10)) > light(frame(11)));
  assert.ok(stripeX(10) - stripeX(9) > 18, 'source frames keep advancing during the fade-out');
  assert.equal(light(frame(11)), 0, 'the last moving frame fades fully to black');
  const mono = (input) => ffmpeg([
    '-i', 'pipe:0', '-vn', '-af', 'aformat=sample_rates=48000:channel_layouts=stereo',
    '-ac', '1', '-ar', '16000', '-f', 's16le', 'pipe:1',
  ], input);
  const audio = mono(mixed.video);
  assert.ok(Math.abs(audio.length / 32000 - mixed.duration) < 0.1);
  const tone = (frequency, start, end, samples = audio) => {
    const first = Math.floor(start * 16000);
    const last = Math.min(samples.length / 2, Math.floor(end * 16000));
    let sine = 0;
    let cosine = 0;
    for (let i = first; i < last; i++) {
      const sample = samples.readInt16LE(i * 2);
      const angle = 2 * Math.PI * frequency * i / 16000;
      sine += sample * Math.sin(angle);
      cosine += sample * Math.cos(angle);
    }
    return Math.hypot(sine, cosine) / (last - first);
  };
  const fullMusic = tone(440, 4.1, 4.3);
  const db = (actual, baseline) => 20 * Math.log10(actual / baseline);
  assert.equal(mixed.audioGainDb, 13);
  assert.ok(Math.abs(db(fullMusic, 0.52 * tone(440, 4.1, 4.3, mono(music))) - 13) < 0.3);
  assert.ok(Math.abs(db(tone(1100, 7, 7.2), tone(1100, 2.5, 2.7, mono(source))) - 13) < 0.3);
  assert.ok(tone(440, .1, .3) < tone(440, 2, 2.2) / 5, 'music ramps up with the title');
  const level = (frequency, center) => tone(frequency, center - .1, center + .1) / fullMusic;
  assert.ok(level(440, 4.75) > .8, 'music starts fading as the scene comes in');
  assert.ok(Math.abs(level(440, 5.5) - .5) < .05, 'music is halfway down one second into the scene');
  for (const center of [6.7, 8, 13, 20, 27, 32]) {
    assert.ok(level(440, center) < .02, `music must not return at ${center}s`);
  }
  assert.ok(tone(1100, 4.1, 4.3) < 1 && tone(1100, 4.6, 4.8) > 500,
    'source sound starts with the moving picture');
  const fullSpeech = tone(1100, 30.1, 30.3);
  assert.ok(tone(1100, 30.3, 30.4) / fullSpeech > .98, 'audio keeps its level until the picture fade');
  const fadeMidpoint = 32.5 - 1 / 24 - 1;
  assert.ok(Math.abs(tone(1100, fadeMidpoint - .05, fadeMidpoint + .05) / fullSpeech - Math.SQRT1_2) < .04,
    'audio is fading halfway through the two-second picture fade');
  assert.ok(tone(1100, 32.43, 32.46) / fullSpeech < .035, 'audio reaches silence as the picture goes black');
});
