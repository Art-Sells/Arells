import seasonOneTitle from './sacfmSeasonOneTitle.json';

const PREVIEW_ID = 'fa9c5148de48554b2e7f88524ff80b37';
const SEASON_ONE_REVISION = 'phone-conversation-v5-season-one-score-v1';
const PADDED_PREVIEW_REVISIONS = new Set([
  SEASON_ONE_REVISION,
  'phone-conversation-v13-seedance-join-v1-season-one-score-v1',
]);

export type SpeakerRole = 'poster' | 'responder';
export type DialogueCue = Readonly<{
  start: number; end: number; speaker: SpeakerRole; text: string; wordStarts: readonly number[];
}>;
export type VisibleDialogue = Pick<DialogueCue, 'speaker' | 'text'>;
export type TitleCards = Readonly<{
  date: readonly string[]; time: string; fadeSeconds: number; holdSeconds: number;
}>;

export function sacfmTitleCards(cards?: TitleCards, revision?: string): TitleCards | undefined {
  // The text is a page overlay: refresh the title on the existing cut without changing its media clock.
  return cards && revision?.endsWith('-season-one-score-v1') ? { ...cards, ...seasonOneTitle } : cards;
}

export function titleOpacity(cards: TitleCards, index: 0 | 1, time: number) {
  const duration = 2 * cards.fadeSeconds + cards.holdSeconds;
  const elapsed = time - index * duration;
  return Math.max(0, Math.min(1, elapsed / cards.fadeSeconds, (duration - elapsed) / cards.fadeSeconds));
}

export function sacfmPictureScale(id: string, revision?: string): number | undefined {
  if (id !== PREVIEW_ID || !revision || !PADDED_PREVIEW_REVISIONS.has(revision)) return undefined;
  // Both 864px cuts have up to 10px of baked-in side padding. The CSS bleed only covers layout gaps.
  return 864 / (864 - 2 * 10);
}

/** Reviewed against the cut with the original nine-second opening. */
const PREVIEW_CUES = [
  { start: 9.32, end: 12.14, speaker: 'poster', text: 'My investment took a hit.',
    wordStarts: [9.32, 9.52, 10.79, 11.39, 11.54] },
  { start: 13.12, end: 16.62, speaker: 'poster', text: 'Now, now I’m wondering if I need to rethink everything.',
    wordStarts: [13.12, 13.28, 13.4, 13.56, 14.13, 14.26, 14.33, 14.58, 14.72, 15.18] },
  { start: 20.68, end: 22.42, speaker: 'responder', text: 'I’d be tempted to change something too.',
    wordStarts: [20.68, 20.76, 20.88, 21.05, 21.2, 21.53, 22.1] },
  { start: 22.93, end: 23.74, speaker: 'responder', text: 'How can I help?',
    wordStarts: [22.93, 23.1, 23.34, 23.48] },
  { start: 25.31, end: 26.55, speaker: 'poster', text: 'What’d you do when that happened?',
    wordStarts: [25.31, 25.41, 25.54, 25.68, 25.96, 26.19] },
  { start: 26.94, end: 29.26, speaker: 'responder', text: 'I bought some Transocean about two weeks ago.',
    wordStarts: [26.94, 27.01, 27.17, 27.44, 27.97, 28.31, 28.55, 28.85] },
  { start: 29.26, end: 30.66, speaker: 'responder', text: 'I’m spread across thirty assets,',
    wordStarts: [29.26, 29.37, 29.73, 30.08, 30.37] },
  { start: 31.03, end: 33.23, speaker: 'responder', text: 'and I’ve been investing for at least six years.',
    wordStarts: [31.03, 31.18, 31.34, 31.55, 31.98, 32.11, 32.25, 32.57, 32.83] },
  { start: 36.52, end: 37.76, speaker: 'poster', text: 'Thanks for talking it through with me.',
    wordStarts: [36.52, 36.63, 36.79, 37.04, 37.13, 37.36, 37.51] },
] as const satisfies readonly DialogueCue[];

const ORIGINAL_PREVIEW_REVISIONS = new Set([
  'phone-conversation-v5-date-time-score-v10',
  'phone-conversation-v5-date-time-score-v12',
  'phone-conversation-v5-date-time-score-v13',
]);

// The same footage now starts 4.5 seconds earlier. Keep centisecond precision at cue boundaries.
const shiftToSeasonOne = (time: number) => (Math.round(time * 100) - 450) / 100;
const SEASON_ONE_CUES = PREVIEW_CUES.map(({ start, end, wordStarts, ...cue }, index) =>
  index === 0
    // The opening sigh and breath aren't dialogue. “My” begins at 6.24s on this cut.
    ? { ...cue, start: 6.24, end: 7.72, wordStarts: [6.24, 6.46, 7.12, 7.33, 7.43] }
    : { ...cue, start: shiftToSeasonOne(start), end: shiftToSeasonOne(end), wordStarts: wordStarts.map(shiftToSeasonOne) },
);

/** Review the timing against the finished cut, not the requested shot times. */
export function validSacfmDialogueCues(input: unknown, duration = Infinity): input is readonly DialogueCue[] {
  if (!Array.isArray(input) || !input.length) return false;
  let endOfPreviousCue = 0;
  const speakers = new Set<SpeakerRole>();
  for (const cue of input) {
    if (!cue || (cue.speaker !== 'poster' && cue.speaker !== 'responder') ||
        typeof cue.text !== 'string' || !cue.text.trim() || cue.text !== cue.text.trim() ||
        !Number.isFinite(cue.start) || !Number.isFinite(cue.end) ||
        cue.start < endOfPreviousCue || cue.end <= cue.start || cue.end > duration ||
        !Array.isArray(cue.wordStarts) || cue.wordStarts.length !== cue.text.split(' ').length ||
        !cue.wordStarts.every((time: number, index: number) => Number.isFinite(time) &&
          time >= cue.start && time < cue.end && (index === 0 || time > cue.wordStarts[index - 1]))) return false;
    endOfPreviousCue = cue.end;
    speakers.add(cue.speaker);
  }
  return speakers.size === 2;
}

/** Cues are cut-specific: prefer timing stored with the video, then the original reviewed previews. */
export function sacfmDialogueCues(id: string, revision?: string, reviewed?: unknown): readonly DialogueCue[] {
  if (revision && validSacfmDialogueCues(reviewed)) return reviewed;
  if (id !== PREVIEW_ID || !revision) return [];
  if (revision === SEASON_ONE_REVISION) return SEASON_ONE_CUES;
  return ORIGINAL_PREVIEW_REVISIONS.has(revision) ? PREVIEW_CUES : [];
}

export function offsetSacfmDialogueCues(cues: readonly DialogueCue[], seconds: number): readonly DialogueCue[] {
  const shift = (time: number) => Math.round((time + seconds) * 1000) / 1000;
  return cues.map(({ start, end, wordStarts, ...cue }) => ({
    ...cue, start: shift(start), end: shift(end), wordStarts: wordStarts.map(shift),
  }));
}

export function dialogueAt(cues: readonly DialogueCue[], currentTime: number): DialogueCue | null {
  return cues.find(({ start, end }) => start <= currentTime && currentTime < end) ?? null;
}

export function visibleDialogueAt(cues: readonly DialogueCue[], currentTime: number, role?: SpeakerRole): VisibleDialogue | null {
  // Hold the most recent line until the first spoken word of its replacement.
  for (let index = cues.length - 1; index >= 0; index--) {
    const { speaker, text, wordStarts } = cues[index];
    if ((!role || speaker === role) && wordStarts[0] <= currentTime) {
      const nextWord = wordStarts.findIndex((start) => start > currentTime);
      return { speaker, text: nextWord < 0 ? text : text.split(' ').slice(0, nextWord).join(' ') };
    }
  }
  return null;
}
