const { spawn } = require('node:child_process');

/** Short-lived private S3 links allow seeking if MP4 metadata is last. */
async function joinPhoneClips([first, second], { reactionBeat, firstClipEnd, fillFrame } = {}) {
  if (!first?.length || !second?.length) throw new Error('Both video clips are required.');
  const inputs = [first, second].map((clip, index) => typeof clip === 'string' ? clip : `pipe:${index + 3}`);
  // Fill the render canvas for new cuts. Historical repairs keep their original framing.
  const normalize = fillFrame
    ? 'scale=864:486:force_original_aspect_ratio=increase:force_divisible_by=2,crop=864:486,setsar=1'
    : 'scale=864:486:force_original_aspect_ratio=decrease,pad=864:486:-1:-1,setsar=1';
  let graph = `[0:v]${normalize}[v0];[1:v]${normalize}[v1];[v0][0:a][v1][1:a]concat=n=2:v=1:a=1[v][a]`;
  if (firstClipEnd !== undefined) {
    if (!Number.isFinite(firstClipEnd) || firstClipEnd <= 0 || reactionBeat) {
      throw new Error('The trim needs a positive end time and cannot be combined with a reaction retime.');
    }
    // Drop a reviewed non-dialogue tail; keep picture and sound together at the join.
    graph = [
      `[0:v]${normalize},setpts=PTS-STARTPTS,trim=end=${firstClipEnd}[v0]`,
      `[0:a]asetpts=PTS-STARTPTS,atrim=end=${firstClipEnd}[a0]`,
      `[1:v]${normalize},setpts=PTS-STARTPTS[v1]`,
      '[1:a]asetpts=PTS-STARTPTS[a1]',
      '[v0][a0][v1][a1]concat=n=2:v=1:a=1[v][a]',
    ].join(';');
  }
  if (reactionBeat) {
    const { tailStart, headLength, extraSeconds } = reactionBeat;
    if (![tailStart, headLength, extraSeconds].every((value) => Number.isFinite(value) && value > 0)) {
      throw new Error('The reaction beat needs positive timing values.');
    }
    // Slow only the speech-free handles on either side of the cut. The spoken audio isn't stretched.
    const retime = (start, length) => `setpts=PTS-STARTPTS,setpts=PTS+${extraSeconds}/TB*clip((T-${start})/${length}\\,0\\,1),fps=24`;
    graph = [
      `[0:v]${normalize},${retime(tailStart, headLength)}[v0]`,
      `[1:v]${normalize},${retime(0, headLength)}[v1]`,
      `[0:a]apad=pad_dur=${extraSeconds}[a0]`,
      `[1:a]adelay=${Math.round(extraSeconds * 1000)}:all=1[a1]`,
      '[v0][a0][v1][a1]concat=n=2:v=1:a=1[v][a]',
    ].join(';');
  }
  const child = spawn('ffmpeg', [
    '-hide_banner', '-v', 'error', '-xerror', '-i', inputs[0], '-i', inputs[1],
    '-filter_complex', graph,
    '-map', '[v]', '-map', '[a]', '-c:v', 'libx264', '-crf', '20', '-pix_fmt', 'yuv420p',
    '-c:a', 'aac', '-b:a', '128k', '-movflags', '+empty_moov+default_base_moof+frag_keyframe', '-f', 'mp4', 'pipe:1',
  ], { stdio: ['ignore', 'pipe', 'pipe', 'pipe', 'pipe'] });

  const output = [];
  let bytes = 0;
  let overflow = false;
  child.stdout.on('data', (chunk) => {
    bytes += chunk.length;
    if (bytes > 64 * 1024 * 1024) {
      overflow = true;
      child.kill();
    } else output.push(chunk);
  });
  let errorText = '';
  child.stderr.setEncoding('utf8');
  child.stderr.on('data', (text) => { errorText = (errorText + text).slice(-4096); });
  const done = new Promise((resolve, reject) => {
    child.once('error', reject);
    child.once('close', (code) => {
      if (overflow) reject(new Error('The joined video exceeds the size limit.'));
      else if (code !== 0 || !bytes) {
        const note = inputs.reduce((text, input) => text.replaceAll(input, '[clip]'), errorText);
        reject(new Error(`Unable to join clips: ${note.replace(/https?:\/\/\S+/g, '[private URL]') || `ffmpeg exit ${code}`}`));
      }
      else resolve(Buffer.concat(output, bytes));
    });
  });
  for (const [index, buffer] of [first, second].entries()) {
    const stream = child.stdio[index + 3];
    // ffmpeg reports the cause if it closes an input early.
    stream.on('error', () => {});
    stream.end(Buffer.isBuffer(buffer) ? buffer : undefined);
  }
  return done;
}

module.exports = { joinPhoneClips };
