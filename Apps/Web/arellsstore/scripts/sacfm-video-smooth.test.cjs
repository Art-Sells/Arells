const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const test = require('node:test');
const { blendRoomTone, smoothSacfmAudio } = require('./sacfm-video-smooth.cjs');

test('a room-tone bridge fills silence without moving samples or changing either side of the edit', () => {
  const pcm = Buffer.alloc(48_000 * 8);
  for (let frame = 0; frame < 48_000; frame++) {
    const level = frame < 12_000 ? .02 : frame >= 36_000 ? .01 : 0;
    pcm.writeFloatLE(level, frame * 8);
    pcm.writeFloatLE(-level, frame * 8 + 4);
  }
  const mixed = blendRoomTone(pcm, [{ start: .25, end: .75, handle: .1 }]);
  assert.equal(mixed.length, pcm.length);
  assert.deepEqual(mixed.subarray(0, 12_000 * 8), pcm.subarray(0, 12_000 * 8));
  assert.deepEqual(mixed.subarray(36_000 * 8), pcm.subarray(36_000 * 8));
  assert.equal(mixed.readFloatLE(12_000 * 8), pcm.readFloatLE(11_999 * 8));
  assert.equal(mixed.readFloatLE(35_999 * 8), pcm.readFloatLE(36_000 * 8));
  assert.ok(Math.abs(mixed.readFloatLE(24_000 * 8) - .015) < .00001);
  assert.ok(Math.abs(mixed.readFloatLE(24_000 * 8 + 4) + .015) < .00001);
  assert.throws(() => blendRoomTone(pcm, [{ start: .05, end: .75, handle: .1 }]), /Invalid room-tone seam/);
});

test('the audio-only pass keeps the original encoded picture packets on the same timeline', { timeout: 15_000 }, async (t) => {
  if (spawnSync('ffmpeg', ['-version']).error || spawnSync('ffprobe', ['-version']).error) {
    t.skip('ffmpeg and ffprobe are not installed');
    return;
  }
  const run = (command, args, input) => {
    const result = spawnSync(command, ['-v', 'error', ...args], { input });
    assert.equal(result.status, 0, String(result.stderr));
    return result.stdout;
  };
  const source = run('ffmpeg', [
    '-f', 'lavfi', '-i', 'testsrc2=s=160x90:r=24:d=1',
    '-f', 'lavfi', '-i', 'sine=frequency=480:sample_rate=48000:duration=1',
    '-c:v', 'libx264', '-c:a', 'aac', '-movflags', '+empty_moov+default_base_moof+frag_keyframe', '-f', 'mp4', 'pipe:1',
  ]);
  const remixed = await smoothSacfmAudio(source, [{ start: .4, end: .6, handle: .1 }]);
  const picturePackets = (input) => run('ffprobe', [
    '-select_streams', 'v', '-show_packets', '-show_data_hash', 'sha256',
    '-show_entries', 'packet=pts_time,dts_time,data_hash', '-of', 'csv=p=0', 'pipe:0',
  ], input);
  assert.deepEqual(picturePackets(remixed), picturePackets(source));
});
