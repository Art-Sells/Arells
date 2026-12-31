// Spoken word budgets for the timed slots below, including app-added facts.
const PHONE_WORD_LIMITS = Object.freeze({
  opening: 6, concern: 10, response: 12, question: 6, decision: 24, thanks: 5, humanClosing: 6,
});
const wordCount = (line) => (line?.trim().match(/\S+/gu) ?? []).length;

/**
 * Author dialogue and camera directions separately. Each spoken segment belongs
 * to one shot and one voice, even when a different person is in frame.
 */
function phoneCallPrompts({ opener, response, question, decision, thanks, humanClosing }) {
  const openingBeats = opener?.trim().match(/^([^.!?\r\n]+[.!])\s+([^.!?\r\n]+[.!])$/u);
  if (!openingBeats) {
    throw new Error('The opener needs two beats: the investment setback, then the concern heard by the listener.');
  }
  const isStatement = (line) => /^[^.!?\r\n]+[.!]$/u.test(line?.trim() ?? '');
  if (!isStatement(thanks) || !isStatement(humanClosing)) {
    throw new Error('Provide a standalone thank-you followed by a separate final sentence.');
  }
  const [, opening, concern] = openingBeats;
  for (const [part, line] of Object.entries({ opening, concern, response, question, decision, thanks, humanClosing })) {
    const words = wordCount(line);
    if (!words || words > PHONE_WORD_LIMITS[part]) {
      throw new Error(`The ${part} does not fit its spoken slot (${PHONE_WORD_LIMITS[part]} words maximum).`);
    }
  }
  const quote = (line) => JSON.stringify(line.trim());
  const style = [
    'Photorealistic natural conversation already in progress. The camera observes quietly. Image 1 is Agent A, a man in glasses outside a school. Image 2 is Agent B, a woman on old stone steps. Keep their original identities and eyes.',
    'Frame each agent in a subtle three-quarter angle. Both agents look just off camera while speaking, listening, and pausing, as if at the person they are talking to, who sits right beside the camera. Their faces stay open to the camera, never turned far to the side. Neither agent ever looks at the camera or at a screen, even for a glance. Hands stay empty. No phones, earbuds, headsets, microphones, or other devices visible in any shot, even if a reference contains one. Do not show a screen, split-screen layout, or call interface.',
    'At 0:00 of each clip and on the first frame of every cut, the visible agent is already looking just off camera. Apply this to both agents from their very first appearance. Do not start with a forward glance or show them turn their gaze away after the shot starts.',
    'Every shot starts at eye level, from the waist up, with the hands in frame. From there the camera pulls back slowly and smoothly for the whole shot, gradually showing more of the place around them, and never goes wider than the knees up. Holding or staying on a shot means no cut; the slow pull-back continues. Each cut starts again from the waist up. Leave clear space above the whole head and room on both sides for both shoulders. Never push in, zoom in, shake, or crop to the face.',
    'Whoever is speaking moves their hands naturally as they talk, with small, relaxed gestures that follow the words, along with slight nods, head tilts, and shifts of weight. Their hands settle when they stop. The listener reacts with small nods, blinks, and breathing. No repeated, exaggerated, or mirrored gestures, and hands never cover the face.',
    'Use the same Agent A voice (Audio 1) and Agent B voice (Audio 2) in both clips. The quoted dialogue is the exact script: say every word once, in order, as written, including contractions, names, and numbers. No stutters, repeated words or syllables, false starts, filler, skipped words, paraphrasing, or ad-libs. Use a relaxed, clear conversational delivery. Camera and pronunciation directions are never spoken.',
    'When the other person is visible, the named speaker continues off camera in the same natural, unfiltered voice, without a change at the cut. The visible listener does not lip-sync. No telephone filtering, echo, doubling, replayed words, or additional voices.',
    'Use exactly one continuous silent beat at each speaker handoff, even across a clip boundary. Time it from the end of the last word to the start of the next speaker. Keep the longer beat after the portfolio line. Do not insert a beat at a camera cut while the same person is still speaking. The closing thank-you and the final sentence are separate lines by A, with an exact two-second silent beat between them and no camera cut. During each beat, keep natural movement, mouths still, and room tone only. No music or on-screen text.',
  ].join(' ');
  return [
    `${style}
0-2s: A is already looking just off camera on the first frame. He sighs and shifts slightly, no speech.
2-3.85s: Hold the same shot. His hands move as he talks. A speaks naturally in Audio 1: ${quote(opening)}
3.85-7.2s: Cut to B already looking just off camera on her first frame, listening with lips still. Only A is audible off camera, in Audio 1: ${quote(concern)}
7.2-8.35s: One silent beat after A's last word. Stay on B as she thinks, without speaking.
8.35-11.85s: Hold the same shot. Her hands move as she talks. B speaks naturally in Audio 2: ${quote(response)}
11.85-13s: One silent beat after B's last word. Stay on B as she looks just off camera, without speaking.
13-14.5s: Cut to A looking just off camera. He gestures lightly as he asks. A speaks naturally in Audio 1: ${quote(question)}
14.5-15s: After A's last word, start the single silent beat across the clip join. Stay on A, without speaking.`,
    `${style}
0-0.65s: Continue the same silent beat across the clip join. A is already looking just off camera on the first frame. Match his shot at the end of the first clip and continue its slow pull-back. No speech.
0.65-7.75s: Cut to B already looking just off camera on her first frame. Her hands move as she talks. She speaks naturally in Audio 2: ${quote(decision)}${/\bTransocean\b/i.test(decision) ? ' Pronunciation direction only: Transocean is trans-OH-shun.' : ''}
7.75-10s: One longer silent beat after B's last word. Stay on the same live shot of B for two and a quarter seconds, her mouth closed as she breathes naturally. Do not cut early, freeze the image, or add dialogue.
10-11.25s: Only after the silent beat on B, cut back to A looking just off camera. He gestures lightly. A speaks the complete thank-you in Audio 1: ${quote(thanks)}
11.25-13.25s: Hold the same live shot of A for exactly two seconds after the last word of the thank-you. He keeps his gaze just off camera, mouth closed, breathing naturally. Room tone only. Neither agent speaks; no cut or freeze.
13.25-14.75s: After the full two-second pause, stay on A as he gestures lightly. In the same voice (Audio 1), he speaks this as its own final sentence: ${quote(humanClosing)}
14.75-15s: Stay on A as he breathes and reacts naturally. Neither voice is audible.`,
  ];
}

module.exports = { phoneCallPrompts, PHONE_WORD_LIMITS, wordCount };
