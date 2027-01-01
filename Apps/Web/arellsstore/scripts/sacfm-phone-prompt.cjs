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
    'Photorealistic phone call already in progress. Image 1 is Agent A, a man in glasses outside a school. Image 2 is Agent B, a woman on old stone steps. Keep their original identities and eyes.',
    'In every shot, the visible agent holds their own phone against their ear with one hand while speaking, listening, and pausing. The camera clearly sees the phone body next to the cheek and the hand gripping it from the first frame to the last. Keep shoulders relaxed; never wedge the phone between ear and shoulder. The free hand stays out of frame. No gestures, switching hands, or raising, lowering, or adjusting the phone. No visible phone screen, earbuds, headsets, microphones, split-screen layout, or call interface.',
    'Frame each agent in a subtle three-quarter angle. Both agents look just off camera while speaking, listening, and pausing. Their faces stay open to the camera, never turned far to the side. Neither agent ever looks at the camera or at a screen, even for a glance.',
    'At 0:00 of each clip and on the first frame of every cut, the visible agent is already looking just off camera. Apply this to both agents from their very first appearance. Do not start with a forward glance or show them turn their gaze away after the shot starts.',
    'Every shot is an eye-level, locked medium close-up from mid-chest up. Leave clear space above the whole head and room on both sides for both shoulders, the entire phone, and the hand holding it. Match this scale on every cut. Never push in, pull back, zoom, shake, or crop to the face.',
    'These clips are consecutive parts of one conversation, not standalone videos. Keep the picture fully lit through the first and last frame of each clip. No fades, fades to black, dissolves, dimming, or end transitions. Continue the live shot through the silent handles at the clip join.',
    'Keep reactions small and natural: breathing, blinks, and subtle facial expressions. The phone stays in place during speech, pauses, and reactions.',
    'Use the same Agent A voice (Audio 1) and Agent B voice (Audio 2) in both clips. The quoted dialogue is the exact script: say every word once, in order, as written, including contractions, names, and numbers. No stutters, repeated words or syllables, false starts, filler, skipped words, paraphrasing, or ad-libs. Use relaxed, natural conversational speech with clear diction, as if the two characters are talking to each other in real time. Match the speaking character’s lips to the line. No narrator, announcer delivery, or separate voice-over. Camera and pronunciation directions are never spoken.',
    'When the listener is visible, the named speaker continues through the listener’s phone in the same natural human voice, with only slight telephone filtering. Keep speech clear and unfiltered when the speaking agent is on camera. The visible listener does not lip-sync. No echo, doubling, replayed words, or additional voices.',
    'Use exactly one continuous silent beat at each speaker handoff, even across a clip boundary. Time it from the end of the last word to the start of the next speaker. Keep the longer beat after the portfolio line. Do not insert a beat at a camera cut while the same person is still speaking. The closing thank-you and the final sentence are separate lines by A, with an exact two-second silent beat between them and no camera cut. During each beat, keep natural movement, mouths still, and room tone only. No music or on-screen text.',
  ].join(' ');
  return [
    `${style}
0-2s: A is already looking just off camera on the first frame. He is visibly holding his phone to his ear with one hand. He sighs and shifts slightly, no speech.
2-3.85s: Hold the same shot. A speaks naturally in Audio 1: ${quote(opening)}
3.85-7.2s: Cut to B already looking just off camera on her first frame, holding her phone to her ear with one hand and listening with lips still. Only A is audible through B's phone, in Audio 1: ${quote(concern)}
7.2-8.35s: One silent beat after A's last word. Stay on B as she thinks, without speaking.
8.35-11.85s: Hold the same shot. B speaks naturally in Audio 2: ${quote(response)}
11.85-13s: One silent beat after B's last word. Stay on B as she looks just off camera, without speaking.
13-14.5s: Cut to A looking just off camera, still holding his phone to his ear with one hand. A speaks naturally in Audio 1: ${quote(question)}
14.5-15s: After A's last word, start the single silent beat across the clip join. Stay on A, without speaking.`,
    `${style}
0-0.65s: Continue the same silent beat across the clip join. A is already looking just off camera on the first frame. Match his locked shot at the end of the first clip, with his hand holding the phone to his ear. No speech.
0.65-7.75s: Cut to B already looking just off camera on her first frame. She is visibly holding her phone to her ear with one hand. She speaks naturally in Audio 2: ${quote(decision)}${/\bTransocean\b/i.test(decision) ? ' Pronunciation direction only: Transocean is trans-OH-shun.' : ''}
7.75-10s: One longer silent beat after B's last word. Stay on the same live shot of B for two and a quarter seconds, her mouth closed as she breathes naturally. Do not cut early, freeze the image, or add dialogue.
10-11.25s: Only after the silent beat on B, cut back to A looking just off camera, still holding his phone to his ear with one hand. A speaks the complete thank-you in Audio 1: ${quote(thanks)}
11.25-13.25s: Hold the same live shot of A for exactly two seconds after the last word of the thank-you. He keeps his gaze just off camera, mouth closed, breathing naturally. Room tone only. Neither agent speaks; no cut or freeze.
13.25-14.75s: After the full two-second pause, stay on A. In the same voice (Audio 1), he speaks this as its own final sentence: ${quote(humanClosing)}
14.75-15s: Stay on A as he breathes and reacts naturally. Neither voice is audible.`,
  ];
}

module.exports = { phoneCallPrompts, PHONE_WORD_LIMITS, wordCount };
