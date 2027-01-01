const { spawnSync } = require('node:child_process');
const path = require('node:path');
const { SEASON_ONE_MUSIC_SECONDS } = require('./sacfm-video-finish.cjs');

const SOUNDTRACK_NAME = 'TheHumanStories.wav';
const soundtrackKey = (prefix) => `${prefix}assets/season-one/TheHumanStories-opening.flac`;

async function defaultSacfmSoundtrack(server) {
  const Bucket = server.s3BucketNameOrThrow();
  const Key = soundtrackKey(server.SACFM_PREFIX);
  try {
    const { Body } = await server.getServerS3().getObject({ Bucket, Key }).promise();
    if (Buffer.isBuffer(Body) && Body.length) return { input: Body, name: SOUNDTRACK_NAME };
  } catch (error) {
    if (!server.isMissingS3Object(error)) throw error;
  }
  throw new Error('The default Season One soundtrack is missing. Run "install-soundtrack" before creating video jobs.');
}

async function installSacfmSoundtrack(server, filename) {
  // Store only the lossless opening used by the default score. Nothing is written locally.
  const source = spawnSync('ffmpeg', [
    '-nostdin', '-v', 'error', '-xerror', '-i', path.resolve(filename),
    '-map', '0:a:0', '-t', String(SEASON_ONE_MUSIC_SECONDS), '-c:a', 'flac', '-f', 'flac', 'pipe:1',
  ], { maxBuffer: 8 << 20, timeout: 30_000 });
  if (source.status !== 0 || !source.stdout?.length) throw new Error('Could not read the Season One soundtrack opening.');
  const Bucket = server.s3BucketNameOrThrow();
  const Key = soundtrackKey(server.SACFM_PREFIX);
  const s3 = server.getServerS3();
  try {
    await s3.putObject({ Bucket, Key, Body: source.stdout, ContentType: 'audio/flac', IfNoneMatch: '*' }).promise();
  } catch (error) {
    if (error.statusCode !== 412 && error.statusCode !== 409) throw error;
    const { Body } = await s3.getObject({ Bucket, Key }).promise();
    if (!Buffer.isBuffer(Body) || !Body.equals(source.stdout)) {
      throw new Error('A different default Season One soundtrack is already stored.');
    }
  }
  return Key;
}

module.exports = { defaultSacfmSoundtrack, installSacfmSoundtrack };
