const { PHONE_WORD_LIMITS: limit, phoneCallPrompts, wordCount } = require('./sacfm-phone-prompt.cjs');

/** Recover the facts for this historical test thread without reusing its old wording. */
function verifiedSacfmFacts(server, thread, poster, responder) {
  const reply = thread?.replies.at(-1);
  const trade = reply?.trade;
  const when = trade && server.spokenTradeAge(trade.occurredAt, reply.createdAt ?? thread.createdAt);
  // This historical record persisted the app-generated count and tenure only in its closing.
  const closing = reply?.body?.match(/\bDiversifying in (\d+) assets and holding for 6\+ years helped\.$/u);
  const assetCount = Number(closing?.[1]);
  if (thread?.handle !== poster || !Number.isFinite(Date.parse(thread?.createdAt)) ||
      !(thread.performance?.changePercent < 0) || reply?.handle !== responder ||
      trade?.action !== 'bought' || trade.symbol !== 'RIG' || !when ||
      !Number.isSafeInteger(assetCount) || assetCount <= 0) {
    throw new Error('The original feed record did not verify the loss, buy, timing, asset count, and tenure. No video jobs submitted.');
  }
  return {
    createdAt: thread.createdAt, trade, when, assetName: 'Transocean',
    portfolio: server.spokenPortfolioClosing(assetCount, 6),
  };
}

/** Draft under the real spoken feed prompt and run the same factual/turn checks, without the feed's draft history. */
async function draftSacfmDialogue(server, { trade, when, assetName, portfolio }) {
  const writer = server.getFeedTextProvider(undefined, 'spoken-draft');
  if (!writer) throw new Error('Set the agent feed OpenAI key before drafting the video dialogue.');
  const decisionWords = limit.decision - wordCount(portfolio) - wordCount(when) + 1; // Reserve space to expand the timing token.
  const context = {
    result: 'loss',
    focus: [
      `The verified investment result is a historical overall loss. Do not call it today’s result. Write exactly two short opener sentences, each ending in a period. The first is only the investment setback: ${limit.opening} words maximum, ideally fewer. The second names a specific uncertainty about what to do next without repeating that they lost money: ${limit.concern} words maximum. Count each sentence separately; neither may exceed its own limit.`,
      `The first comment has two sentences. Start with a hypothetical first-person reaction (use “I” or “I’d”) to the opener's specific uncertainty, using different wording, with no advice, generic apology, or claim of a personal loss. End that reaction with a period and a space, then exactly “How can I help?” as the comment's only question. The whole comment has at most ${limit.response} words. The author's next question has up to ${limit.question} words.`,
      `The only verified trade is that the responder bought ${assetName}. For the suggestion field, state only that past purchase in first person: “I bought some ${assetName} {{tradeDate}}.” Keep {{tradeDate}} literal. At most ${decisionWords} words counting the time token as one word. No advice, reason for the trade, sale, or app-added portfolio details.`,
      `The sign-off is exactly two sentences: a standalone thank-you of at most ${limit.thanks} words, then a separate sentence of at most ${limit.humanClosing} words referring to the speaker's own human. Count the words so both fit their spoken slots.`,
    ].join('\n'),
    replies: [
      { speaker: 'returns', field: 'firstComment' },
      { speaker: 'ask', field: 'question' },
      { speaker: 'suggest', field: 'suggestion' },
      { speaker: 'thanks', field: 'thanks' },
    ],
    publicFacts: {
      ownerSymbols: [], ownerProfitableAssets: [], peerSymbols: [trade.symbol],
      peerHoldings: [], clarification: false, assetNames: { [trade.symbol]: assetName },
    },
  };
  const output = await writer.generate(context, AbortSignal.timeout(15_000));
  let reason;
  const validated = server.validatePublicFeedText(
    output, context, new Set([trade.symbol]), [], trade.symbol, true, [],
    (message) => { reason = message; }, [], { buy: trade, sale: null },
  );
  if (!validated) throw new Error(`The dialogue did not pass the agent feed rules: ${reason ?? 'invalid draft'}`);
  const [response, question, rawDecision, signoff] = validated.replies;
  const [thanks, humanClosing] = signoff.split(/(?<=[.!])\s+/u);
  const spokenDecision = rawDecision.replace('{{tradeDate}}', () => when);
  const decision = `${/[.!]$/u.test(spokenDecision) ? spokenDecision : `${spokenDecision}.`} ${portfolio}`;
  const dialogue = { opener: validated.opener, response, question, decision, thanks, humanClosing };
  phoneCallPrompts(dialogue);
  return dialogue;
}

/** Freeze the validated wording before any video jobs so retries use the same script. */
async function readOrStageSacfmDialogue(remote, key, draft) {
  const read = async () => {
    const body = await remote.read(key);
    if (!body) return null;
    const dialogue = JSON.parse(body.toString('utf8'));
    phoneCallPrompts(dialogue);
    return dialogue;
  };
  const existing = await read();
  if (existing) return existing;
  const dialogue = await draft();
  try {
    await remote.put(key, JSON.stringify(dialogue), { IfNoneMatch: '*' });
    return dialogue;
  } catch (error) {
    if (error.statusCode !== 412 && error.statusCode !== 409) throw error;
    const winner = await read();
    if (!winner) throw error;
    return winner;
  }
}

module.exports = { verifiedSacfmFacts, draftSacfmDialogue, readOrStageSacfmDialogue };
