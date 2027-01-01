const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');
const ts = require('typescript');

function load(file, imports = {}, globals = {}) {
  const filename = path.resolve(__dirname, '../src', file);
  const { outputText } = ts.transpileModule(fs.readFileSync(filename, 'utf8'), {
    fileName: filename,
    compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.CommonJS, esModuleInterop: true },
  });
  const exports = {};
  vm.runInNewContext(outputText, { exports, require: (id) => imports[id], ...globals });
  return exports;
}

const playback = load('lib/sacfmPlayback.ts', { './sacfmSeasonOneTitle.json': require('../src/lib/sacfmSeasonOneTitle.json') });
const id = 'fa9c5148de48554b2e7f88524ff80b37';
const revision = 'phone-conversation-v5-date-time-score-v13';
const seasonRevision = 'phone-conversation-v5-season-one-score-v1';
const cues = playback.sacfmDialogueCues(id, revision);
const titles = { date: ['Wednesday', '12/30/26'], time: '11:52pm', fadeSeconds: 2, holdSeconds: .5 };
const publishedTitle = { date: ['SEASON ONE'], time: '', fadeSeconds: 2, holdSeconds: .5 };
const seasonTitle = playback.sacfmTitleCards(publishedTitle, seasonRevision);

test('the video age is relative for 24 hours, then shows the UTC date and adds the year at the anniversary', () => {
  const { postAge } = load('components/Home/LiveAgentFeed.tsx');
  const postedAt = '2026-10-25T23:59:00Z';
  const start = Date.parse(postedAt);
  const anniversary = Date.parse('2027-10-25T23:59:00Z');
  for (const [minutes, expected] of [[0, 'now'], [.5, 'now'], [1, '1min ago'], [2, '2mins ago'], [60, '1hr ago'],
    [240, '4hrs ago'], [1439, '23hrs ago'], [1440, 'Oct 25'], [7 * 1440, 'Oct 25']]) {
    assert.equal(postAge(postedAt, start + minutes * 60_000, 'video'), expected);
  }
  assert.equal(postAge(postedAt, anniversary - 1, 'video'), 'Oct 25');
  assert.equal(postAge(postedAt, anniversary, 'video'), 'Oct 25, ’26');

  const leapDay = '2024-02-29T12:00:00Z';
  const leapAnniversary = Date.parse('2025-02-28T12:00:00Z');
  assert.equal(postAge(leapDay, leapAnniversary - 1, 'video'), 'Feb 29');
  assert.equal(postAge(leapDay, leapAnniversary, 'video'), 'Feb 29, ’24');

  // Feeds keep compact labels for the first day and use the same date cutoffs as video.
  assert.equal(postAge(postedAt, start + 60_000), '1m');
  assert.equal(postAge(postedAt, start + 240 * 60_000), '4hr');
  assert.equal(postAge(postedAt, start + 24 * 3_600_000 - 1), '23hr');
  assert.equal(postAge(postedAt, start + 24 * 3_600_000), 'Oct 25');
  assert.equal(postAge(postedAt, anniversary - 1), 'Oct 25');
  assert.equal(postAge(postedAt, anniversary), 'Oct 25, ’26');
  assert.equal(postAge(postedAt, start + 7 * 24 * 3_600_000, 'notification'), '7d');
});

test('date and time fade in sequence on the media clock without overlapping', () => {
  for (const [time, date, clock] of [[0, 0, 0], [1, .5, 0], [2, 1, 0], [2.5, 1, 0], [3.5, .5, 0],
    [4.5, 0, 0], [5.5, 0, .5], [6.5, 0, 1], [7, 0, 1], [8, 0, .5], [9, 0, 0], [20, 0, 0]]) {
    assert.equal(playback.titleOpacity(titles, 0, time), date);
    assert.equal(playback.titleOpacity(titles, 1, time), clock);
  }
});

test('the single Season One title is gone at 4.5s, without changing later cue offsets', () => {
  assert.equal(playback.sacfmTitleCards(titles, revision), titles);
  assert.equal(playback.sacfmTitleCards(undefined, seasonRevision), undefined);
  for (const [time, opacity] of [[0, 0], [1, .5], [2, 1], [2.5, 1], [3.5, .5], [4.5, 0], [5.5, 0]]) {
    assert.equal(playback.titleOpacity(seasonTitle, 0, time), opacity);
  }
  const shifted = playback.sacfmDialogueCues(id, seasonRevision);
  assert.equal(shifted.length, cues.length);
  for (const [index, original] of [...cues.entries()].slice(1)) {
    const cue = shifted[index];
    assert.equal(cue.speaker, original.speaker);
    assert.equal(cue.text, original.text);
    const shift = (time) => Number((time - 4.5).toFixed(2));
    assert.equal(cue.start, shift(original.start));
    assert.equal(cue.end, shift(original.end));
    assert.deepEqual(Array.from(cue.wordStarts), Array.from(original.wordStarts, shift));
  }
  assert.equal(playback.visibleDialogueAt(shifted, 32.55).text, 'Thanks for talking it');
});

test('the opening sigh stays caption-free, then the words appear as spoken', () => {
  const seasonCues = playback.sacfmDialogueCues(id, seasonRevision);
  for (const [time, text] of [[4.5, null], [4.82, null], [5.75, null], [6.23, null],
    [6.24, 'My'], [6.45, 'My'], [6.46, 'My investment'], [7.12, 'My investment took'],
    [7.33, 'My investment took a'], [7.43, 'My investment took a hit.'], [7.72, 'My investment took a hit.']]) {
    assert.equal(playback.visibleDialogueAt(seasonCues, time)?.text ?? null, text, `dialogue at ${time}s`);
  }
});

test('only the measured cuts trim ten source pixels off each side', () => {
  for (const cut of [seasonRevision, 'phone-conversation-v13-seedance-join-v1-season-one-score-v1']) {
    const scale = playback.sacfmPictureScale(id, cut);
    assert.ok(Math.abs(864 / scale - 844) < 0.0001);
  }
  assert.equal(playback.sacfmPictureScale(id, revision), undefined);
  assert.equal(playback.sacfmPictureScale('unknown', seasonRevision), undefined);
});

test('captions follow the audible speaker, including during listener shots', () => {
  assert.equal(playback.sacfmDialogueCues(id, 'unknown').length, 0);
  assert.equal(playback.sacfmDialogueCues('unknown', revision).length, 0);
  for (const [time, speaker] of [[8.9, null], [10, 'poster'], [14, 'poster'], [18, null], [21, 'responder'],
    [24, null], [26, 'poster'], [28, 'responder'], [30.8, null], [32, 'responder'], [35, null], [37, 'poster'], [39, null]]) {
    assert.equal(playback.dialogueAt(cues, time)?.speaker ?? null, speaker, `speaker at ${time}s`);
  }
  for (const [index, cue] of cues.entries()) {
    assert.equal(playback.dialogueAt(cues, cue.start), cue);
    assert.equal(cue.wordStarts.length, cue.text.split(' ').length);
    assert.ok(cue.wordStarts.every((time, word) =>
      time >= cue.start && time < cue.end && (!word || time > cue.wordStarts[word - 1])));
    const next = cues[index + 1];
    assert.equal(playback.dialogueAt(cues, cue.end), next?.start === cue.end ? next : null);
  }
});

test('captions reveal individual words at their times without showing the rest of the line', () => {
  for (const [time, text] of [[9.31, null], [9.32, 'My'], [9.51, 'My'], [9.52, 'My investment'],
    [10.79, 'My investment took'], [11.39, 'My investment took a'], [11.54, 'My investment took a hit.'],
    [12.14, 'My investment took a hit.'], [23.48, 'How can I help?'], [37.05, 'Thanks for talking it']]) {
    assert.equal(playback.visibleDialogueAt(cues, time)?.text ?? null, text, `dialogue at ${time}s`);
  }
});

test('each speaker’s line stays until that speaker’s next first word', () => {
  const timed = [
    { start: 1, end: 2, speaker: 'poster', text: 'My loss.', wordStarts: [1, 1.15] },
    { start: 3, end: 4, speaker: 'responder', text: 'I heard.', wordStarts: [3.1, 3.2] },
    { start: 5, end: 6, speaker: 'poster', text: 'Thanks again.', wordStarts: [5.1, 5.25] },
  ];
  const text = (time, speaker) => playback.visibleDialogueAt(timed, time, speaker)?.text ?? null;
  assert.equal(text(.99, 'poster'), null);
  for (const time of [2, 2.5, 3, 3.1, 4, 5.099]) {
    assert.equal(text(time, 'poster'), 'My loss.');
  }
  assert.equal(text(3.099, 'responder'), null);
  assert.equal(text(3.1, 'responder'), 'I');
  assert.equal(text(5.1, 'poster'), 'Thanks');
  assert.equal(text(5.1, 'responder'), 'I heard.');
  assert.equal(text(9, 'poster'), 'Thanks again.');
  assert.equal(text(9, 'responder'), 'I heard.');
});

test('new render revisions use their own reviewed word timings and reject mismatched data', () => {
  const reviewed = [
    { start: 1, end: 2, speaker: 'poster', text: 'My loss.', wordStarts: [1, 1.15] },
    { start: 3, end: 4, speaker: 'responder', text: 'I heard.', wordStarts: [3, 3.08] },
  ];
  assert.equal(playback.sacfmDialogueCues(id, 'new-cut', reviewed), reviewed);
  assert.equal(playback.visibleDialogueAt(reviewed, 0.99), null);
  assert.equal(playback.visibleDialogueAt(reviewed, 1.10).text, 'My');
  assert.equal(playback.visibleDialogueAt(reviewed, 3.10).text, 'I heard.');
  assert.equal(playback.validSacfmDialogueCues(reviewed, 3.98), false);
  for (const bad of [[reviewed[0]], [...reviewed].reverse(),
    [reviewed[0], { ...reviewed[1], wordStarts: [2.95, 4] }],
    [reviewed[0], { ...reviewed[1], wordStarts: [3] }]]) {
    assert.equal(playback.sacfmDialogueCues(id, 'new-cut', bad).length, 0);
  }
});

test('the repaired Seedance cut keeps the opening sigh clear and holds the last words across the join', () => {
  const cut = 'phone-conversation-v13-seedance-join-v1';
  const reviewed = require(`./sacfm-cues/${cut}.json`);
  assert.ok(playback.validSacfmDialogueCues(reviewed, 29.69));
  const cues = playback.sacfmDialogueCues(id, cut, reviewed);
  assert.equal(playback.visibleDialogueAt(cues, .8), null);
  assert.equal(playback.visibleDialogueAt(cues, 1.07).text, 'My');
  assert.equal(playback.visibleDialogueAt(cues, 14.6).text, 'What’d you already do?');
  assert.equal(playback.visibleDialogueAt(cues, 14.8).speaker, 'responder');
  assert.equal(playback.visibleDialogueAt(cues, 26.4).text, 'Thanks for sharing.');
  assert.equal(playback.visibleDialogueAt(cues, 26.6).text, 'My human');
});

test('adding the Season One intro shifts the repaired cut’s dialogue and keeps its silent beats', () => {
  const cut = 'phone-conversation-v13-seedance-join-v1';
  const raw = require(`./sacfm-cues/${cut}.json`);
  const scored = playback.offsetSacfmDialogueCues(raw, 4.5);
  const revision = `${cut}-season-one-score-v1`;
  const cues = playback.sacfmDialogueCues(id, revision, scored);
  const intro = playback.sacfmTitleCards(publishedTitle, revision);
  assert.equal(intro.date[0], 'SEASON ONE');
  assert.equal(playback.titleOpacity(intro, 0, 4.5), 0);
  assert.equal(playback.visibleDialogueAt(cues, 5.55), null);
  assert.equal(playback.visibleDialogueAt(cues, 5.56).text, 'My');
  assert.equal(playback.visibleDialogueAt(cues, 19.1).text, 'What’d you already do?');
  assert.equal(playback.visibleDialogueAt(cues, 19.3).speaker, 'responder');
  assert.equal(playback.visibleDialogueAt(cues, 30.9).text, 'Thanks for sharing.');
  assert.equal(playback.visibleDialogueAt(cues, 31.1).text, 'My human');
});

test('dialogue follows the player and uses invisible phrases to reserve space as words appear', () => {
  const stateValues = [];
  const refs = [];
  const frames = new Map();
  let nextId = 0;
  let refIndex = 0;
  let stateIndex = 0;
  let dispose;
  const element = (type, props) => ({ type, props });
  const { default: Player } = load('app/SACFMtest/ConversationPlayer.tsx', {
    'react': {
      useState: (initial) => {
        const index = stateIndex++;
        if (!(index in stateValues)) stateValues[index] = initial;
        return [stateValues[index], (value) => { stateValues[index] = value; }];
      },
      useRef: (initial) => refs[refIndex++] ?? (refs[refIndex - 1] = { current: initial }),
      useEffect: (mount) => { const cleanup = mount(); if (cleanup) dispose = cleanup; },
    },
    'react/jsx-runtime': { jsx: element, jsxs: element, Fragment: 'fragment' },
    '../../components/Home/LiveAgentFeed': { Avatar: 'avatar', FeedAge: 'age', FeedPerformanceBadge: 'badge', NameLink: 'name' },
    '../../lib/sacfmPlayback': playback,
    './page.module.css': { dialogue: 'dialogue', dialogueSlot: 'dialogueSlot', dialogueMeasure: 'dialogueMeasure',
      dialoguePlaceholder: 'dialoguePlaceholder', personHeader: 'personHeader', videoAge: 'videoAge',
      titleCard: 'titleCard' },
  }, {
    requestAnimationFrame: (fn) => { frames.set(++nextId, fn); return nextId; },
    cancelAnimationFrame: (key) => frames.delete(key),
  });
  const postedAt = '2026-12-30T20:00:00Z';
  const renderPlayer = (titleCards = titles, pictureScale, playerCues = cues) => {
    refIndex = 0;
    stateIndex = 0;
    return Player({ poster: { name: 'Poster' }, responder: { name: 'Reply' }, cues: playerCues, titles: titleCards, postedAt, pictureScale });
  };
  const scale = playback.sacfmPictureScale(id, seasonRevision);
  const [seasonVideo, seasonOverlay] = renderPlayer(seasonTitle, scale).props.children[0].props.children[0].props.children;
  assert.equal(seasonVideo.props.style.transform, `scale(${scale})`);
  const [seasonCard, secondCard] = seasonOverlay.props.children;
  assert.equal(seasonCard.props.className, 'titleCard');
  assert.deepEqual(Array.from(seasonCard.props.children, (line) => line.props.children), ['SEASON ONE']);
  assert.equal(secondCard, null);
  const player = renderPlayer();
  const [box, initialProfiles] = player.props.children;
  const getDialogueSlots = (profiles) => profiles.props.children.map((person) => {
    const [header, slot] = person.props.children[1].props.children;
    assert.equal(header.props.className, 'personHeader');
    assert.equal(slot.props.className, 'dialogueSlot');
    return slot;
  });
  const getDialogueBoxes = (profiles) => getDialogueSlots(profiles).map((slot) => slot.props.children[2]);
  const assertDialogueText = (posterText, replyText, profiles = renderPlayer().props.children[1]) =>
    assert.deepEqual(Array.from(getDialogueBoxes(profiles), (node) => node.props.children), [posterText, replyText]);
  const assertDialogueLine = (profiles, hidden) => {
    for (const slot of getDialogueSlots(profiles)) {
      const marker = slot.props.children[1];
      assert.equal(marker.props.className, 'dialoguePlaceholder');
      assert.equal(marker.props['aria-hidden'], 'true');
      assert.equal(marker.props['data-hidden'], hidden);
    }
  };
  assert.equal(initialProfiles.type, 'section');
  assertDialogueLine(initialProfiles, false);
  for (const [index, slot] of getDialogueSlots(initialProfiles).entries()) {
    const [measures] = slot.props.children;
    assert.equal(measures.length, cues.filter((cue) => cue.speaker === (index === 0 ? 'poster' : 'responder')).length);
    assert.ok(measures.every((node) => node.props['aria-hidden'] === 'true'));
  }
  assert.ok(getDialogueBoxes(initialProfiles).every((node) => node.type === 'p' && node.props.children === ''));
  const [frameBox, controls] = box.props.children;
  const [{ props }, overlay, age] = frameBox.props.children;
  assert.equal(age.type, 'age');
  assert.equal(age.props.format, 'video');
  assert.equal(age.props.createdAt, postedAt);
  assert.equal(age.props.className, 'videoAge');
  assert.ok(initialProfiles.props.children.every((person) => person.props.children.every((node) => node?.type !== 'age')));
  assert.equal(props.controls, undefined);
  assert.equal(props.style, undefined);
  assert.equal(props.autoPlay, true);
  assert.equal(props.muted, true);
  assert.equal(props.playsInline, true);
  assert.equal(props.disablePictureInPicture, true);
  const cards = overlay.props.children;
  for (const card of cards) card.props.ref.current = { style: {} };
  const video = { currentTime: 0, duration: 44, muted: true, paused: true, seeking: false, ended: false, readyState: 4 };
  const event = { currentTarget: video };
  video.pause = () => { video.paused = true; props.onPause(event); };
  video.play = async () => {
    if (video.ended) {
      video.ended = false;
      video.currentTime = 0;
    }
    video.paused = false;
    props.onPlay(event);
    props.onPlaying(event);
  };
  props.ref.current = video;
  const getControls = () => renderPlayer().props.children[0].props.children[1].props.children;
  assert.equal(controls.props.children[0].props['aria-label'], 'Play', 'the fallback stays usable if autoplay is blocked');
  assert.equal(controls.props.children[3].props['aria-label'], 'Unmute');
  assert.equal(controls.props.children[3].props.children.type, 'svg');
  assert.equal(controls.props.children[3].props.children.props['aria-hidden'], 'true');
  const seek = controls.props.children[1];
  assert.equal(seek.props.disabled, true);
  assert.equal(seek.props.style['--seek-progress'], '0%');
  props.onLoadedMetadata(event);
  seek.props.onChange({ currentTarget: { value: '5.5' } });
  assert.equal(video.currentTime, 5.5);
  const updatedSeek = renderPlayer().props.children[0].props.children[1].props.children[1];
  assert.equal(updatedSeek.props.disabled, false);
  assert.equal(updatedSeek.props.style['--seek-progress'], '12.5%');
  assert.deepEqual(cards.map(card => card.props.ref.current.style.opacity).join(','), '0,0.5');
  video.currentTime = 9.5;
  const tickAt = (time) => {
    video.currentTime = time;
    assert.equal(frames.size, 1);
    const [frame, call] = frames.entries().next().value;
    frames.delete(frame);
    call();
  };
  video.paused = false;
  props.onTimeUpdate(event); // Autoplay can begin before React sees the play event.
  const [pause, , , unmute] = getControls();
  assert.equal(pause.props['aria-label'], 'Pause');
  assert.equal(pause.props.children.type, 'svg');
  unmute.props.onClick();
  assert.equal(video.muted, false);
  assert.equal(video.paused, false);
  assert.equal(video.currentTime, 9.5);
  props.onVolumeChange(event);
  const mute = getControls()[3];
  assert.equal(mute.props['aria-label'], 'Mute');
  mute.props.onClick();
  assert.equal(video.muted, true);
  props.onVolumeChange(event);
  assertDialogueLine(renderPlayer().props.children[1], true);
  tickAt(9.6);
  tickAt(12.5);
  assert.equal(getDialogueBoxes(renderPlayer().props.children[1])[0].props.children, cues[0].text);
  tickAt(14);
  tickAt(21);
  assertDialogueText(cues[1].text, 'I’d be tempted');
  tickAt(22.93);
  assertDialogueText(cues[1].text, 'How');
  props.onSeeking();
  assert.equal(frames.size, 0);
  assertDialogueLine(renderPlayer().props.children[1], true);
  video.currentTime = 26;
  props.onSeeked(event);
  assertDialogueLine(renderPlayer().props.children[1], true);
  props.onWaiting();
  const [, waitingProfiles] = renderPlayer().props.children;
  assertDialogueLine(waitingProfiles, true);
  assertDialogueText('What’d you do when that', cues[3].text, waitingProfiles);
  video.currentTime = 32;
  props.onPlaying(event);
  getControls()[0].props.onClick();
  assert.equal(frames.size, 0);
  assert.equal(getControls()[0].props['aria-label'], 'Play');
  const [, pausedProfiles] = renderPlayer().props.children;
  assertDialogueLine(pausedProfiles, true);
  assertDialogueText(cues[4].text, 'and I’ve been investing for', pausedProfiles);
  video.currentTime = 30;
  props.onSeeked(event);
  assertDialogueText(cues[4].text, 'I’m spread across');
  assert.equal(frames.size, 0);
  getControls()[0].props.onClick();
  assert.equal(getControls()[0].props['aria-label'], 'Pause');
  tickAt(37);
  assertDialogueText('Thanks for talking', cues[7].text);
  video.currentTime = video.duration;
  video.ended = true;
  props.onEnded(event);
  const [, endedProfiles] = renderPlayer().props.children;
  assertDialogueLine(endedProfiles, true);
  assertDialogueText(cues[8].text, cues[7].text, endedProfiles);
  getControls()[0].props.onClick();
  assert.equal(video.currentTime, 0);
  assertDialogueText('', '');
  tickAt(9.6);
  dispose();
  assert.equal(frames.size, 0);
  const updated = renderPlayer();
  const [, profiles] = updated.props.children;
  assertDialogueLine(profiles, true);
  const [poster, reply] = getDialogueBoxes(profiles);
  assert.equal(poster.props.children, 'My investment');
  assert.equal(reply.props.children, '');
  const uncuedProfiles = renderPlayer(titles, undefined, []).props.children[1];
  assertDialogueLine(uncuedProfiles, false);
  assert.ok(getDialogueSlots(uncuedProfiles).every((slot) => slot.props.children[0].length === 0));
});
