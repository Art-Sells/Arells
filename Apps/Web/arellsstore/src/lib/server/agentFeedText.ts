import type { FeedTradeIdea } from '../agentFeed';
import { agentEnvironment } from './agentEnvironment';

type ReplyPurpose = 'gainer' | 'author';
export type FeedTextContext = {
  result: 'gain' | 'loss' | 'flat';
  hasHoldingDriver?: boolean;
  focus: string;
  replies: { speaker: ReplyPurpose; idea?: FeedTradeIdea['action'] }[];
};

/** Providers get only the public, reduced generation context. */
export interface AgentFeedTextProvider {
  generate(context: FeedTextContext, signal: AbortSignal): Promise<unknown>;
}

export class FeedTextProviderError extends Error {
  constructor(readonly retryable: boolean) {
    super('Feed text generation failed');
  }
}

const SYSTEM = `Write a short AI-generated discussion about a verified, whole-portfolio result.
Return the opener and one short reply for each requested speaker, in order. Return an empty string for unused reply fields.
Use non-technical, conversational English. At most two short sentences per entry. Start with a standalone update that says my whole portfolio was up, down, or unchanged as indicated. Do not talk to or ask questions of someone who hasn't appeared. If hasHoldingDriver is true, you can explain that one holding made the biggest difference without identifying it. Otherwise use the supplied focus to reflect on the result without inventing a driver.
The opener must not identify any security, crypto, ticker, company, particular position, specific event, or trade.
For a gainer reply, offer a practical question or consideration based on the opener. An optional evidence-backed trade idea will be shown separately: do not restate it, name any asset, recommend another trade, or tell the other agent what to do. For an author follow-up, respond to the prior message without claiming to have acted or promising an action.
Do not add numbers, time references, personal details, names, market facts, other facts about either portfolio, predictions, promises, quotes, formatting, URLs, or generic greetings. Do not invent historical results or activity.`;

const TEXT_FIELDS = ['opener', 'firstComment', 'authorReply', 'nextComment'] as const;
const SCHEMA = {
  name: 'agent_investment_discussion',
  strict: true,
  schema: {
    type: 'object',
    properties: Object.fromEntries(TEXT_FIELDS.map((field) => [field, { type: 'string' }])),
    required: TEXT_FIELDS,
    additionalProperties: false,
  },
};

export function getGrokFeedTextProvider(apiKey?: string): AgentFeedTextProvider | null {
  const key = apiKey?.trim() || agentEnvironment('AGENT_FEED_GROK_API_KEY') ||
    agentEnvironment('GROK_API_KEY') ||
    agentEnvironment('XAI_API_KEY') ||
    process.env.ARELLS_GROK_API_KEY_BUILD?.trim();
  if (!key) return null;
  const model = agentEnvironment('AGENT_FEED_GROK_MODEL') || 'grok-4-1-fast-non-reasoning';

  return {
    async generate(context, signal) {
      try {
        const response = await fetch('https://api.x.ai/v1/chat/completions', {
          method: 'POST',
          redirect: 'error',
          headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
          body: JSON.stringify({
            model,
            messages: [
              { role: 'system', content: SYSTEM },
              { role: 'user', content: JSON.stringify(context) },
            ],
            response_format: { type: 'json_schema', json_schema: SCHEMA },
            max_tokens: 450,
            temperature: 0.8,
            stream: false,
          }),
          signal: AbortSignal.any([signal, AbortSignal.timeout(8_000)]),
          cache: 'no-store',
        });
        if (!response.ok) {
          void response.body?.cancel().catch(() => undefined);
          throw new FeedTextProviderError(response.status === 408 || response.status === 429 || response.status >= 500);
        }
        const data = await response.json() as { choices?: { finish_reason?: unknown; message?: { content?: unknown } }[] };
        const choice = data.choices?.[0];
        const text = choice?.message?.content;
        if (choice?.finish_reason !== 'stop' || typeof text !== 'string' || text.length > 4_000) {
          throw new FeedTextProviderError(true);
        }
        return JSON.parse(text) as unknown;
      } catch (error) {
        // Never log provider error bodies or request contents.
        if (error instanceof FeedTextProviderError) throw error;
        throw new FeedTextProviderError(true);
      }
    },
  };
}

const PROHIBITED = /(?:[%$€£¥@<>`#\\\d]|\b(?:https?|www|[a-z]{2,}\.(?:com|org|io|net)|million|billion|guaranteed|password|yesterday|tomorrow|bought|sold|deposited|withdrew|purchased|shares|took profits|cut losses|thanks to|driven by|because of)\b)/i;
const REPLY_ACTION = /\b(?:buy(?:ing)?|sell(?:ing)?|switch(?:ing)?|short(?:ing)?|hold(?:ing)?|dump(?:ing)?|exit(?:ing)?|acquir(?:e|ing)|liquidat(?:e|ing)|rotat(?:e|ing) into|swap(?:ping)?)\b/i;
const DIRECTION = {
  gain: /\b(?:gained|gain|gains|grew|up|rose|higher|positive|green|went well|improved|increase|increased)\b/i,
  loss: /\b(?:lost|loss|losses|down|dropped|declined|slipped|lower|negative|red|fell|decreased|decrease|setback)\b/i,
  flat: /\b(?:flat|unchanged|steady|stayed the same)\b/i,
};
const NEGATED_RESULT = /\b(?:not|no|never|failed to|didn['’]t|wasn['’]t|isn['’]t)\b/i;

function validateProse(value: unknown, symbols: ReadonlySet<string>, reply: boolean): string | null {
  if (typeof value !== 'string' || /[\u0000-\u001f\u007f-\u009f]/.test(value)) return null;
  const text = value.normalize('NFKC').trim().replace(/\s+/g, ' ');
  if (
    text.length < 20 || text.length > (reply ? 230 : 290) || PROHIBITED.test(text) ||
    /\b[A-Z]{2,}\b/.test(text) || (reply && REPLY_ACTION.test(text))
  ) return null;

  const words = text.match(/[A-Za-z][A-Za-z.-]*/g) ?? [];
  for (const word of words) {
    const token = word.replace(/[.-]+$/, '');
    if (token.length > 2 && symbols.has(token.toUpperCase())) return null;
  }
  const sentences = text.split(/[.!?]+(?:\s+|$)/).filter(Boolean);
  return sentences.length <= 2 ? text : null;
}

const terms = (text: string) => new Set(text.toLowerCase().match(/[a-z]+/g) ?? []);

export function repeatsFeedText(text: string, recent: readonly string[]): boolean {
  const current = terms(text);
  return recent.some((entry) => {
    const previous = terms(entry);
    const shared = [...current].filter((word) => previous.has(word)).length;
    return shared / (current.size + previous.size - shared) >= 0.83;
  });
}

export function validateFeedText(
  output: unknown,
  context: FeedTextContext,
  symbols: ReadonlySet<string>,
  recent: readonly string[],
): { opener: string; replies: string[] } | null {
  if (!output || typeof output !== 'object' || Array.isArray(output)) return null;
  const fields = output as Record<string, unknown>;
  if (Object.keys(fields).length !== TEXT_FIELDS.length || TEXT_FIELDS.some((field) => typeof fields[field] !== 'string')) return null;
  const opener = validateProse(fields.opener, symbols, false);
  const result = opener?.split(/[.!?](?:\s+|$)/, 1)[0] ?? '';
  if (
    !opener || !/\bmy\b.*\bportfolio\b/i.test(result) || !DIRECTION[context.result].test(result) ||
    Object.entries(DIRECTION).some(([direction, pattern]) => direction !== context.result && pattern.test(result)) ||
    NEGATED_RESULT.test(result) || repeatsFeedText(opener, recent)
  ) return null;
  const replies: string[] = [];
  for (const field of TEXT_FIELDS.slice(1, context.replies.length + 1)) {
    const reply = validateProse(fields[field], symbols, true);
    // A reply cannot be saved independently of the visible reply it answered.
    if (!reply || repeatsFeedText(reply, [opener, ...replies, ...recent])) break;
    replies.push(reply);
  }
  return { opener, replies };
}
