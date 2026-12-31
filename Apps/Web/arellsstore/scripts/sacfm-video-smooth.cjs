const { spawn, spawnSync } = require('node:child_process');

const SAMPLE_RATE = 48_000;
const CHANNELS = 2;
const FRAME_BYTES = CHANNELS * Float32Array.BYTES_PER_ELEMENT;
const MAX_BYTES = 64 * 1024 * 1024;
const TIMEOUT = 45_000;

/** Bridge speech-free seams with the actual room tone from either side. Times are on the final media clock. */
function blendRoomTone(pcm, seams) {
  const frames = pcm.length / FRAME_BYTES;
  const output = Buffer.from(pcm);
  let previousEnd = 0;
  for (const { start, end, handle } of seams) {
    const [from, to, length] = [start, end, handle].map((time) => Math.round(time * SAMPLE_RATE));
    if (![from, to, length].every(Number.isSafeInteger) || to - from < 2 || length < 2 ||
        from - length < previousEnd || to + length > frames) {
      throw new Error('Invalid room-tone seam or handles.');
    }
    // Reflect the clean handles so a bridge longer than a handle can repeat without a hard loop point.
    const reflect = (index) => {
      const step = index % (2 * length);
      return step < length ? step : 2 * length - 1 - step;
    };
    for (let frame = from; frame < to; frame++) {
      const mix = (1 - Math.cos(Math.PI * (frame - from) / (to - from - 1))) / 2;
      const left = from - 1 - reflect(frame - from);
      const right = to + reflect(to - 1 - frame);
      for (let channel = 0; channel < CHANNELS; channel++) {
        const offset = (index) => index * FRAME_BYTES + channel * Float32Array.BYTES_PER_ELEMENT;
        const sample = (1 - mix) * pcm.readFloatLE(offset(left)) + mix * pcm.readFloatLE(offset(right));
        output.writeFloatLE(sample, offset(frame));
      }
    }
    previousEnd = to;
  }
  return output;
}

async function smoothSacfmAudio(video, seams) {
  const format = ['-f', 'f32le', '-ar', String(SAMPLE_RATE), '-ac', String(CHANNELS)];
  const decoded = spawnSync('ffmpeg', [
    '-hide_banner', '-v', 'error', '-xerror', '-i', 'pipe:0', '-map', '0:a:0', ...format, 'pipe:1',
  ], { input: video, maxBuffer: MAX_BYTES, timeout: TIMEOUT });
  if (decoded.error || decoded.status !== 0 || !decoded.stdout?.length) throw new Error('Could not decode the original audio.');
  const mixed = blendRoomTone(decoded.stdout, seams);
  // Delay the MP4 header so the edit list can account for AAC priming without shifting the picture.
  const ffmpeg = spawn('ffmpeg', [
    '-hide_banner', '-v', 'error', '-xerror', '-i', 'pipe:0', ...format, '-i', 'pipe:3',
    '-map', '0:v:0', '-map', '1:a:0', '-c:v', 'copy', '-c:a', 'aac', '-b:a', '160k',
    '-movflags', '+delay_moov+default_base_moof+frag_keyframe', '-f', 'mp4', 'pipe:1',
  ], { stdio: ['pipe', 'pipe', 'pipe', 'pipe'], timeout: TIMEOUT });
  const chunks = [];
  let size = 0;
  let error = '';
  ffmpeg.stdout.on('data', (chunk) => {
    size += chunk.length;
    if (size > MAX_BYTES) ffmpeg.kill();
    else chunks.push(chunk);
  });
  ffmpeg.stderr.setEncoding('utf8').on('data', (chunk) => { error = (error + chunk).slice(-4096); });
  const done = new Promise((resolve, reject) => {
    ffmpeg.once('error', reject);
    ffmpeg.once('close', (code) => {
      if (size > MAX_BYTES) reject(new Error('The remixed video exceeds the size limit.'));
      else if (code !== 0 || !size) reject(new Error(`Unable to remux audio: ${error || `ffmpeg exit ${code}`}`));
      else resolve(Buffer.concat(chunks));
    });
  });
  for (const [stream, data] of [[ffmpeg.stdin, video], [ffmpeg.stdio[3], mixed]]) {
    stream.on('error', () => {}); // The child process reports failures.
    stream.end(data);
  }
  return done;
}

module.exports = { blendRoomTone, smoothSacfmAudio };
