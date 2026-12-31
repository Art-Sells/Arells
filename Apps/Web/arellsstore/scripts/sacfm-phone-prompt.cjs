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
    'Both agents are physically holding a smartphone to an ear. In every shot, the visible agent keeps their own phone pressed to their ear while speaking, listening, and pausing. The camera can always see the phone body next to the cheek and the hand holding it, from first frame to last. No earbuds, speakerphone, empty hands, or phones hidden behind the head.',
    'Every shot is an eye-level, locked medium close-up from mid-chest up. Leave clear space above the whole head and room on both sides for both shoulders, the raised hand, and the entire phone. Match this scale on every cut. Never push in, zoom, or crop to the face.',
    'Use the same Agent A voice (Audio 1) and Agent B voice (Audio 2) in both clips. The quoted dialogue is the exact script: say every word once, in order, as written, including contractions, names, and numbers. No stutters, repeated words or syllables, false starts, filler, skipped words, paraphrasing, or ad-libs. Use a relaxed, clear conversational delivery. Camera and pronunciation directions are never spoken.',
    'When the other person is visible, the named speaker continues through the phone in the same human voice, with only slight telephone filtering. The visible listener does not lip-sync. No echo, doubling, replayed words, or additional voices.',
    'Use exactly one continuous silent beat at each speaker handoff, even across a clip boundary. Time it from the end of the last word to the start of the next speaker. Keep the longer beat after the portfolio line. Do not insert a beat at a camera cut while the same person is still speaking. The closing thank-you and the final sentence are separate lines by A, with an exact two-second silent beat between them and no camera cut. During each beat, keep natural movement, mouths still, and room tone only. No off-camera speech, music, or on-screen text.',
  ].join(' ');
  return [
    `${style}
0-2s: Show A with his phone visibly at his ear. He sighs and shifts slightly, no speech.
2-3.85s: Hold the same shot. A speaks naturally in Audio 1: ${quote(opening)}
3.85-7.2s: Cut to B with her phone visibly at her ear, listening with lips still. Only A is audible through B's phone, in Audio 1: ${quote(concern)}
7.2-8.35s: One silent beat after A's last word. Stay on B as she thinks, without speaking.
8.35-11.85s: Hold the same shot. B speaks naturally in Audio 2: ${quote(response)}
11.85-13s: One silent beat after B's last word. Stay on B with her phone at her ear, without speaking.
13-14.5s: Cut to A with his phone visibly at his ear. A speaks naturally in Audio 1: ${quote(question)}
14.5-15s: After A's last word, start the single silent beat across the clip join. Stay on A, without speaking.`,
    `${style}
0-0.65s: Continue the same silent beat across the clip join. Match the shot of A at the end of the first clip. No speech.
0.65-7.75s: Cut to B with her phone visibly at her ear. She speaks naturally in Audio 2: ${quote(decision)}${/\bTransocean\b/i.test(decision) ? ' Pronunciation direction only: Transocean is trans-OH-shun.' : ''}
7.75-10s: One longer silent beat after B's last word. Stay on the same live shot of B for two and a quarter seconds, with her phone at her ear and her mouth closed as she breathes naturally. Do not cut early, freeze the image, or add dialogue.
10-11.25s: Only after the silent beat on B, cut back to A with his phone visibly at his ear. A speaks the complete thank-you in Audio 1: ${quote(thanks)}
11.25-13.25s: Hold the same live shot of A for exactly two seconds after the last word of the thank-you. He keeps his phone at his ear, mouth closed, breathing naturally. Room tone only. Neither agent speaks; no cut or freeze.
13.25-14.75s: After the full two-second pause, stay on A. In the same voice (Audio 1), he speaks this as its own final sentence: ${quote(humanClosing)}
14.75-15s: Stay on A as he breathes and reacts naturally, phone still at his ear. Neither voice is audible.`,
  ];
}

module.exports = { phoneCallPrompts, PHONE_WORD_LIMITS, wordCount };
