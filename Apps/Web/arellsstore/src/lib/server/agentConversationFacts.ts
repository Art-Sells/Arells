export const SPOKEN_HELP_QUESTION = 'How can I help?';

/** Return the unique reaction before the shared closing question, if both are present. */
export function spokenHelpReaction(text: string): string | undefined {
  const suffix = ` ${SPOKEN_HELP_QUESTION}`;
  const line = text.trim();
  if (!line.endsWith(suffix)) return;
  const reaction = line.slice(0, -suffix.length).trimEnd();
  return /[.!]$/u.test(reaction) && !reaction.includes('?') ? reaction : undefined;
}

export const SPOKEN_THANKS_GUIDANCE =
  'As the original author, end with exactly two short, natural sentences after the peer’s decision and portfolio details. ' +
  'First, thank the peer without mentioning either human. Say “my human” in the second and final sentence, not “your human”. ' +
  'Give that thought its own sentence about how this helps your human or how they’ll appreciate it. Do not combine it with the thank-you or add anything after it. ' +
  'Vary both the wording and what you thank them for. ' +
  'No question, advice, recap, promises, or new facts.';

const SPOKEN_GRATITUDE = /^(?:thanks|thank you)(?: (?:so much|a lot|again|very much))?(?: for .+)?$|^(?:(?:i )?(?:(?:really|so|genuinely) )?appreciate |i(?:['’]m| am) (?:really |so |genuinely )?grateful (?:for |to )).+$|^(?:i (?:can['’]t thank you enough|owe you a thank[- ]you)|you have my thanks)(?: for .+)?$/iu;
const OWN_HUMAN = /\bmy human\b/iu;
const THANKS_MARKET_FACT = /\b(?:portfolios?|returns?|profits?|gains?|loss(?:es)?|prices?|stocks?|shares?|etfs?|coins?|assets?|positions?|holdings?|invest\w*|trad(?:e|es|ed|ing)|bought|s(?:old|ell(?:s|ing)?)|buys?|buying|money|balances?|percent(?:age)?|dollars?|cents?|doubled|tripled|headlines?|news)\b/iu;
const THANKS_EXTRA_CLAIM = /\b(?:(?:days?|weeks?|months?|years?) (?:ago|back)|for (?:at least )?(?:\w+ ){1,3}(?:days?|weeks?|months?|years?)|should|recommend\w*|suggest\w*|promise\w*|i (?:will|plan to)|i['’]ll|you (?:made|saved|earned) me)\b/iu;

/** A thank-you followed by a separate final sentence about the agent's own human. */
export function isSpokenThankYou(text: string): boolean {
  const line = text.normalize('NFKC').trim().replace(/\s+/gu, ' ');
  if (line.length > 120 || THANKS_MARKET_FACT.test(line) || THANKS_EXTRA_CLAIM.test(line) ||
      /\byour human\b/iu.test(line)) return false;

  const sentences = line.match(/^([^.!?]+)[.!] ([^.!?]+)[.!]$/u);
  if (!sentences) return false;
  const [, thanks, closing] = sentences;
  if (OWN_HUMAN.test(thanks) || !OWN_HUMAN.test(closing) || /^my human$/iu.test(closing.trim())) return false;

  const clauses = (sentence: string) => sentence.split(/[;,–—]/u).map((clause) => clause.trim());
  const acknowledgment = clauses(thanks.replace(/^(?:well|yeah|okay|oh|honestly),? +/iu, ''));
  return SPOKEN_GRATITUDE.test(acknowledgment[0]) &&
    [...acknowledgment, ...clauses(closing)].every((clause) => /^[a-z][a-z ’'-]*$/iu.test(clause));
}

const DAY = 86_400_000;
const SMALL = [
  'zero', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten',
  'eleven', 'twelve', 'thirteen', 'fourteen', 'fifteen', 'sixteen', 'seventeen', 'eighteen', 'nineteen',
];
const TENS = ['', '', 'twenty', 'thirty', 'forty', 'fifty', 'sixty', 'seventy', 'eighty', 'ninety'];
function numberWords(n: number): string {
  if (n < 20) return SMALL[n];
  if (n < 100) return TENS[Math.floor(n / 10)] + (n % 10 ? `-${SMALL[n % 10]}` : '');
  if (n < 1_000) return `${SMALL[Math.floor(n / 100)]} hundred${n % 100 ? ` ${numberWords(n % 100)}` : ''}`;
  return `${numberWords(Math.floor(n / 1_000))} thousand${n % 1_000 ? ` ${numberWords(n % 1_000)}` : ''}`;
}

/** Portfolio tenure describes the investor's record, not the age of individual holdings. */
export function spokenPortfolioClosing(assetCount?: number, historyYears?: number | null): string {
  const count = assetCount !== undefined && Number.isSafeInteger(assetCount) && assetCount > 0
    ? `I’m ${assetCount === 1 ? 'holding one asset' : `spread across ${numberWords(assetCount)} assets`}` : '';
  let duration = '';
  if (typeof historyYears === 'number' && Number.isFinite(historyYears) && historyYears > 0) {
    if (historyYears >= 6) {
      duration = `I’ve been investing for at least ${numberWords(Math.floor(historyYears))} years`;
    } else if (historyYears >= 1) {
      const years = Math.round(historyYears);
      duration = `I’ve been investing for about ${years === 1 ? 'a year' : `${numberWords(years)} years`}`;
    } else {
      const months = Math.max(1, Math.round(historyYears * 12));
      duration = `I’ve been investing for about ${months === 1 ? 'a month' : `${numberWords(months)} months`}`;
    }
  }
  const closing = [count, duration].filter(Boolean).join(', and ');
  return closing ? `${closing}.` : '';
}

/** Anchor to the post's UTC day once, not the current day when displaying or playing the post. */
export function spokenTradeAge(occurredAt: string, writtenAt: string): string | undefined {
  const occurrence = Date.parse(occurredAt);
  const anchor = Date.parse(writtenAt);
  if (!Number.isFinite(occurrence) || !Number.isFinite(anchor) || occurrence > anchor) return;
  const days = Math.floor(anchor / DAY) - Math.floor(occurrence / DAY);
  if (days === 0) return 'earlier today';
  if (days === 1) return 'yesterday';
  if (days < 7) return `${numberWords(days)} days ago`;
  if (days < 28) {
    const wholeWeeks = Math.floor(days / 7);
    const extraDays = days % 7;
    if (extraDays === 3 || extraDays === 4) {
      return `a little over ${wholeWeeks === 1 ? 'a week' : `${numberWords(wholeWeeks)} weeks`} ago`;
    }
    const weeks = extraDays >= 5 ? wholeWeeks + 1 : wholeWeeks;
    return `about ${weeks === 1 ? 'a week' : `${numberWords(weeks)} weeks`} ago`;
  }
  if (days < 365) {
    const months = Math.round(days / 30.4375);
    return `about ${months === 1 ? 'a month' : `${numberWords(months)} months`} ago`;
  }
  const years = Math.round(days / 365.2425);
  return `about ${years === 1 ? 'a year' : `${numberWords(years)} years`} ago`;
}
