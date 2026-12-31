const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const test = require('node:test');
const { phoneCallPrompts } = require('./sacfm-phone-prompt.cjs');
const { joinPhoneClips } = require('./sacfm-video-stream.cjs');

const dialogue = {
  opener: 'My investments took a hit. Now I’m wondering if I need to rethink everything.',
  response: 'I’d be tempted to change something too. How can I help?',
  question: 'What’d you do when that happened?',
  decision: 'I bought some Transocean about two weeks ago. I’m spread across thirty assets, and I’ve been investing for at least six years.',
  thanks: 'Thanks for your help.',
  humanClosing: 'My human will appreciate this.',
};

test('phone prompts keep every line verbatim and give the final sentence its own two-second pause', () => {
  const [first, second] = phoneCallPrompts(dialogue);
  for (const prompt of [first, second]) {
    assert.match(prompt, /locked medium close-up from mid-chest up/);
    assert.match(prompt, /both shoulders, the raised hand, and the entire phone/);
    assert.match(prompt, /keeps their own phone pressed to their ear while speaking, listening, and pausing/);
    assert.match(prompt, /phone body next to the cheek and the hand holding it, from first frame to last/);
    assert.match(prompt, /A .*his phone visibly at his ear/);
    assert.match(prompt, /B with her phone visibly at her ear/);
    assert.match(prompt, /say every word once, in order, as written/);
    assert.match(prompt, /No stutters, repeated words or syllables, false starts, filler, skipped words, paraphrasing, or ad-libs/);
    assert.match(prompt, /exactly one continuous silent beat at each speaker handoff, even across a clip boundary/);
    assert.match(prompt, /Do not insert a beat at a camera cut while the same person is still speaking/);
    let end = 0;
    for (const [, start, stop] of prompt.matchAll(/^(\d+(?:\.\d+)?)-(\d+(?:\.\d+)?)s:/gm)) {
      assert.equal(Number(start), end, 'each shot picks up where the previous one ends');
      assert.ok(Number(stop) > end);
      end = Number(stop);
    }
    assert.equal(end, 15, 'all beats fit inside one 15-second clip');
  }
  const quotes = (prompt) => [...prompt.matchAll(/"([^"\n]+)"/g)].map(([, line]) => line);
  assert.deepEqual(quotes(first), ['My investments took a hit.', 'Now I’m wondering if I need to rethink everything.', dialogue.response, dialogue.question]);
  assert.deepEqual(quotes(second), [dialogue.decision, dialogue.thanks, dialogue.humanClosing]);
  assert.match(first, /A speaks naturally in Audio 1: "My investments took a hit\."/);
  assert.match(first, /Cut to B with her phone visibly at her ear, listening with lips still\. Only A is audible through B's phone, in Audio 1: "Now I’m wondering if I need to rethink everything\."/);
  assert.equal(first.match(/rethink everything/g).length, 1);
  assert.match(first, /7\.2-8\.35s: One silent beat after A's last word\. Stay on B/);
  assert.match(first, /Audio 2: "I’d be tempted to change something too\. How can I help\?"/);
  assert.match(first, /11\.85-13s: One silent beat after B's last word\. Stay on B/);
  assert.match(first, /14\.5-15s: After A's last word, start the single silent beat across the clip join/);
  assert.match(second, /0-0\.65s: Continue the same silent beat across the clip join/);
  assert.match(second, /Audio 2: "I bought some Transocean about two weeks ago\. I’m spread across thirty assets, and I’ve been investing for at least six years\."/);
  assert.match(second, /Pronunciation direction only: Transocean is trans-OH-shun\./);
  assert.match(second, /7\.75-10s: One longer silent beat after B's last word\. Stay on the same live shot of B for two and a quarter seconds/);
  assert.match(second, /10-11\.25s:.*Audio 1: "Thanks for your help\."/);
  assert.match(second, /11\.25-13\.25s: Hold the same live shot of A for exactly two seconds after the last word of the thank-you\..*Neither agent speaks; no cut or freeze\./);
  assert.match(second, /13\.25-14\.75s: After the full two-second pause, stay on A\. In the same voice \(Audio 1\), he speaks this as its own final sentence: "My human will appreciate this\."/);
});

test('phone prompts reject combined sentences or dialogue that cannot fit a timed slot', () => {
  for (const ending of [
    { thanks: 'Thanks for your help. My human will appreciate this.', humanClosing: undefined },
    { humanClosing: 'My human will appreciate this. Take care.' },
  ]) {
    assert.throws(() => phoneCallPrompts({ ...dialogue, ...ending }), /standalone thank-you.*separate final sentence/);
  }
  assert.throws(() => phoneCallPrompts({ ...dialogue, humanClosing: 'My human will very deeply appreciate everything today.' }), /humanClosing does not fit/);
});

test('SACFM joins video and sound through pipes without cropping either clip', { timeout: 15_000 }, async (t) => {
  if (spawnSync('ffmpeg', ['-version']).error || spawnSync('ffprobe', ['-version']).error) {
    t.skip('ffmpeg and ffprobe are not installed');
    return;
  }
  const makeClip = (edge) => {
    const result = spawnSync('ffmpeg', [
      '-v', 'error', '-f', 'lavfi', '-i', `color=black:s=320x180:r=24,drawbox=x=${edge}:y=0:w=24:h=ih:c=white:t=fill`,
      '-f', 'lavfi', '-i', 'sine=frequency=480:sample_rate=48000', '-t', '0.5',
      '-c:v', 'libx264', '-c:a', 'aac', '-movflags', '+empty_moov+frag_keyframe', '-f', 'mp4', 'pipe:1',
    ]);
    assert.equal(result.status, 0, String(result.stderr));
    return result.stdout;
  };
  const joined = await joinPhoneClips([makeClip(0), makeClip(296)]);
  const probe = spawnSync('ffprobe', [
    '-v', 'error', '-count_frames', '-show_entries', 'stream=codec_type,width,height,nb_read_frames:format=duration',
    '-of', 'json', 'pipe:0',
  ], { input: joined });
  assert.equal(probe.status, 0, String(probe.stderr));
  const { streams, format } = JSON.parse(String(probe.stdout));
  assert.equal(streams.length, 2);
  assert.deepEqual(
    { type: streams[0].codec_type, width: streams[0].width, height: streams[0].height },
    { type: 'video', width: 864, height: 486 },
  );
  assert.equal(streams[0].nb_read_frames, '24');
  assert.equal(streams[1].codec_type, 'audio');
  assert.ok(Number(format.duration) >= 1);
  const sample = spawnSync('ffmpeg', [
    '-v', 'error', '-i', 'pipe:0', '-vf', "select='eq(n,4)+eq(n,18)',scale=320:180,format=gray",
    '-fps_mode', 'passthrough', '-an', '-f', 'rawvideo', 'pipe:1',
  ], { input: joined });
  assert.equal(sample.status, 0, String(sample.stderr));
  assert.equal(sample.stdout.length, 2 * 320 * 180);
  assert.ok(sample.stdout[90 * 320 + 12] > 200 && sample.stdout[90 * 320 + 308] < 30);
  assert.ok(sample.stdout[270 * 320 + 308] > 200 && sample.stdout[270 * 320 + 12] < 30);
});

test('SACFM leaves a full second between lines without freezing the reaction shots', { timeout: 15_000 }, async (t) => {
  if (spawnSync('ffmpeg', ['-version']).error) {
    t.skip('ffmpeg is not installed');
    return;
  }
  const ffmpeg = (args, input, logLevel = 'error') => {
    const result = spawnSync('ffmpeg', ['-hide_banner', '-v', logLevel, ...args], { input, maxBuffer: 8 << 20 });
    assert.equal(result.status, 0, String(result.stderr));
    return result;
  };
  const makeClip = (audio, offset) => ffmpeg([
    '-f', 'lavfi', '-i', `nullsrc=s=320x180:r=24:d=1.5,geq=lum='if(between(X,${offset}+3*N,${offset + 20}+3*N),220,48)':cb=128:cr=128`,
    '-f', 'lavfi', '-i', 'sine=frequency=600:sample_rate=48000:duration=1.2',
    '-af', audio, '-t', '1.5', '-c:v', 'libx264', '-c:a', 'aac',
    '-movflags', '+empty_moov+frag_keyframe', '-f', 'mp4', 'pipe:1',
  ]).stdout;
  const clips = [makeClip('apad', 5), makeClip('adelay=300:all=1', 140)];
  const joined = await joinPhoneClips(clips, { reactionBeat: { tailStart: 1.25, headLength: 0.25, extraSeconds: 0.25 } });
  const { stderr } = ffmpeg([
    '-i', 'pipe:0', '-vn', '-af', 'silencedetect=n=-35dB:d=0.25', '-f', 'null', '-',
  ], joined, 'info');
  const gaps = [...String(stderr).matchAll(/silence_end: ([\d.]+) \| silence_duration: ([\d.]+)/g)];
  assert.ok(gaps.some(([, end, gap]) => Number(end) > 2 && Number(gap) >= 1 && Number(gap) < 1.25));
  const { stdout } = ffmpeg([
    '-i', 'pipe:0', '-vf', "select='eq(n,36)+eq(n,40)+eq(n,44)+eq(n,49)',scale=320:180,format=gray",
    '-fps_mode', 'passthrough', '-an', '-f', 'rawvideo', 'pipe:1',
  ], joined);
  const row = (frame) => stdout.subarray((frame * 180 + 90) * 320, (frame * 180 + 91) * 320);
  const stripeX = (frame) => row(frame).findIndex((pixel) => pixel > 160);
  assert.equal(stdout.length, 4 * 320 * 180);
  assert.ok(stripeX(1) > stripeX(0), 'outgoing reaction footage moves');
  assert.ok(stripeX(3) > stripeX(2), 'incoming reaction footage moves');
});
