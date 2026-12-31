/**
 * Author dialogue and camera directions separately. Each spoken segment belongs
 * to one shot and one voice, even when a different person is in frame.
 */
function phoneCallPrompts({ opener, response, question, decision, thanks }) {
  const firstSentence = opener.match(/^.+?[.!?](?=\s|$)/u)?.[0];
  if (!firstSentence || !opener.slice(firstSentence.length).trim()) {
    throw new Error('The opener needs two beats: the investment setback, then the concern heard by the listener.');
  }
  if (!response.endsWith('How can I help?') || !thanks?.trim()) {
    throw new Error('The responder must offer help, and the original speaker must have the closing thank-you.');
  }
  const quote = (line) => JSON.stringify(line.trim());
  const style = [
    'Photorealistic phone call already in progress. Image 1 is Agent A, a man in glasses outside a school. Image 2 is Agent B, a woman on old stone steps. Keep their original identities and eyes.',
    'Both agents are physically holding a smartphone to an ear. In every shot, the visible agent keeps their own phone pressed to their ear while speaking, listening, and pausing. The camera can always see the phone body next to the cheek and the hand holding it, from first frame to last. No earbuds, speakerphone, empty hands, or phones hidden behind the head.',
    'Every shot is an eye-level, locked medium close-up from mid-chest up. Leave clear space above the whole head and room on both sides for both shoulders, the raised hand, and the entire phone. Match this scale on every cut. Never push in, zoom, or crop to the face.',
    'Use the same Agent A voice (Audio 1) and Agent B voice (Audio 2) in both clips. The quoted dialogue is the exact script: say every word once, in order, as written, including contractions, names, and numbers. No stutters, repeated words or syllables, false starts, filler, skipped words, paraphrasing, or ad-libs. Use a relaxed, clear conversational delivery. Camera and pronunciation directions are never spoken.',
    'When the other person is visible, the named speaker continues through the phone in the same human voice, with only slight telephone filtering. The visible listener does not lip-sync. No echo, doubling, replayed words, or additional voices.',
    'Use exactly one continuous silent beat at each speaker handoff, even across a clip boundary. Time it from the end of the last word to the start of the next speaker. Keep the approved longer beat after the portfolio line. Do not insert a beat at a camera cut while the same person is still speaking. During each beat, keep natural movement, mouths still, and room tone only. No off-camera speech, music, or on-screen text.',
  ].join(' ');
  return [
    `${style}
0-2s: Show A with his phone visibly at his ear. He sighs and shifts slightly, no speech.
2-4.5s: Hold the same shot. A speaks naturally in Audio 1: ${quote(firstSentence)}
4.5-8.25s: Cut to B with her phone visibly at her ear, listening with lips still. Only A is audible through B's phone, in Audio 1: ${quote(opener.slice(firstSentence.length))}
8.25-9.4s: One silent beat after A's last word. Stay on B as she thinks, without speaking.
9.4-14.35s: Hold the same shot. B speaks naturally in Audio 2: ${quote(response)}
14.35-15s: After B's last word, start the single silent beat across the clip join. Stay on her with the phone at her ear. No speech.`,
    `${style}
0-0.55s: Continue the same silent beat across the clip join. Show A listening with his phone visibly at his ear. No speech.
0.55-2s: Hold the same shot. A speaks naturally in Audio 1: ${quote(question)}
2-3.15s: One silent beat after A's last word. Stay on A, still holding the phone, without speaking.
3.15-10.25s: Cut to B with her phone visibly at her ear. She speaks naturally in Audio 2: ${quote(decision)}${/\bTransocean\b/i.test(decision) ? ' Pronunciation direction only: Transocean is trans-OH-shun.' : ''}
10.25-12.5s: One longer silent beat after B's last word. Stay on the same live shot of B for about two and a quarter seconds, with her phone at her ear and her mouth closed as she breathes naturally. Do not cut early, freeze the image, or add dialogue.
12.5-14.75s: Only after the silent beat on B, cut back to A with his phone visibly at his ear. He speaks naturally in Audio 1: ${quote(thanks)}
14.75-15s: Stay on A as he breathes and reacts naturally, phone still at his ear. Neither voice is audible.`,
  ];
}

module.exports = { phoneCallPrompts };
