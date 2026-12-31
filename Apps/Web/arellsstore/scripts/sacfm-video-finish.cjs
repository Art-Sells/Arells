const { spawn, spawnSync } = require('node:child_process');
const seasonOneTitle = require('../src/lib/sacfmSeasonOneTitle.json');

const WIDTH = 864;
const HEIGHT = 486;
const FPS = 24;
const FADE = 2;
const HOLD = 0.5;
const INTRO = FADE + HOLD + FADE;
const SAMPLE_RATE = 48000;
const MIX_GAIN_DB = 13;
const PEAK_LIMIT = 0.7943; // -2 dBFS leaves headroom for AAC overshoot.

function inspectVideo(video) {
  const probe = spawnSync('ffprobe', [
    '-v', 'error', '-count_frames', '-show_entries', 'stream=codec_name,codec_type,width,height,duration,nb_read_frames',
    '-of', 'json', 'pipe:0',
  ], { input: video, timeout: 30_000 });
  if (probe.error || probe.status !== 0 || probe.stderr?.length) throw new Error('The video did not decode.');
  const { streams } = JSON.parse(String(probe.stdout));
  const picture = streams.find(({ codec_type }) => codec_type === 'video');
  const sound = streams.find(({ codec_type }) => codec_type === 'audio');
  // The format-level duration on a pipe can report just the first MP4 fragment.
  const duration = Math.max(Number(picture?.duration), Number(sound?.duration));
  if (!Number.isFinite(duration) || duration <= 0 ||
      !(Number(picture.nb_read_frames) > 0) || !(Number(sound.nb_read_frames) > 0)) {
    throw new Error('The video is missing a complete picture or audio track.');
  }
  return { picture, sound, duration };
}

/** Keep the opening black for the theme-aware web title, and mix the music in memory. */
async function finishSacfmVideo(video, soundtrack) {
  const { picture } = inspectVideo(video);
  const sceneFrames = Math.round(Number(picture.duration) * FPS);
  const fadeFrames = FADE * FPS;
  if (sceneFrames < fadeFrames * 2 + 1) throw new Error('The scene is too short for both fades.');
  const end = INTRO + sceneFrames / FPS;
  const audioFormat = `aformat=sample_rates=${SAMPLE_RATE}:channel_layouts=stereo`;
  const graph = [
    '[1:v]format=yuv420p,setsar=1[intro]',
    `[0:v]setpts=PTS-STARTPTS,fps=${FPS},scale=${WIDTH}:${HEIGHT},setsar=1,format=yuv420p,` +
      `trim=end_frame=${sceneFrames},fade=t=in:n=${fadeFrames},` +
      `fade=t=out:s=${sceneFrames - 1 - fadeFrames}:n=${fadeFrames}[scene]`,
    '[intro][scene]concat=n=2:v=1:a=0[picture]',
    `[0:a]${audioFormat},asetpts=PTS-STARTPTS,adelay=${INTRO * 1000}:all=1,` +
      `apad=whole_dur=${end.toFixed(7)},atrim=duration=${end.toFixed(7)}[speech]`,
    `[2:a]${audioFormat},asetpts=PTS-STARTPTS,atrim=duration=${INTRO + FADE},` +
      `afade=t=in:d=${FADE},afade=t=out:st=${INTRO}:d=${FADE},volume=0.52[music]`,
    `[speech][music]amix=inputs=2:duration=first:normalize=0,volume=${MIX_GAIN_DB}dB,` +
      `alimiter=limit=${PEAK_LIMIT}:level=0:latency=1[sound]`,
  ].join(';');

  const inputs = [
    '-i', 'pipe:0',
    '-f', 'lavfi', '-i', `color=c=black:s=${WIDTH}x${HEIGHT}:r=${FPS}:d=${INTRO}`,
    '-i', Buffer.isBuffer(soundtrack) ? 'pipe:3' : soundtrack,
  ];
  const child = spawn('ffmpeg', [
    '-hide_banner', '-v', 'error', '-xerror', ...inputs, '-filter_complex', graph,
    '-map', '[picture]', '-map', '[sound]', '-c:v', 'libx264', '-preset', 'fast', '-crf', '19', '-pix_fmt', 'yuv420p',
    '-c:a', 'aac', '-b:a', '160k', '-movflags', '+empty_moov+default_base_moof+frag_keyframe', '-f', 'mp4', 'pipe:1',
  ], { stdio: ['pipe', 'pipe', 'pipe', 'pipe'], timeout: 120_000 });

  const chunks = [];
  let bytes = 0;
  let stderr = '';
  child.stdout.on('data', (chunk) => {
    bytes += chunk.length;
    if (bytes > 64 * 1024 * 1024) child.kill();
    else chunks.push(chunk);
  });
  child.stderr.setEncoding('utf8').on('data', (part) => { stderr = (stderr + part).slice(-4096); });
  const output = new Promise((resolve, reject) => {
    child.once('error', reject);
    child.once('close', (code) => {
      if (bytes > 64 * 1024 * 1024) reject(new Error('The finished video exceeds the size limit.'));
      else if (code !== 0 || !bytes) reject(new Error(`Unable to finish the video: ${stderr || `ffmpeg exit ${code}`}`));
      else resolve(Buffer.concat(chunks));
    });
  });
  for (const [fd, data] of [[0, video], [3, soundtrack]]) {
    child.stdio[fd].on('error', () => {}); // ffmpeg reports causes on stderr if it closes an input early.
    child.stdio[fd].end(Buffer.isBuffer(data) ? data : undefined);
  }
  // Keep the existing metadata keys so older page builds can read the same S3 cut.
  const titleCards = { ...seasonOneTitle, fadeSeconds: FADE, holdSeconds: HOLD };
  return { video: await output, duration: end, titleCards, audioGainDb: MIX_GAIN_DB };
}

module.exports = { finishSacfmVideo, inspectVideo };
