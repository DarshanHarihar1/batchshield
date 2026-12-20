import { chat as rawChat, type Usage } from '@forge/llm';
import { kvs } from '@forge/kvs';
import { EVIDENCE_LABEL, type ChaseFacts, type UntrustedExtraction } from '../core/index';

// 5.5 models reject temperature and top_p. Leave both off every chat() call.
const SERIAL_RE = /^[A-Z0-9-]{4,40}$/;
const BATCH_RE = /^[A-Z0-9-]{2,40}$/;
const MODEL_TIMEOUT_MS = 8_000;

// Hard monthly stop for AI spend. Forge has no billing cap, so the app enforces one.
export const LLM_MONTHLY_CAP_USD = 2;
// USD per 1M tokens [input, output], from the Forge LLMs pricing page.
const PRICE: Record<string, [number, number]> = {
  'claude-haiku-5-5': [0.5, 2.5],
  'claude-sonnet-5-5': [2, 10],
};

function spendKey(): string {
  return `bs:v1:llm-spend:${new Date().toISOString().slice(0, 7)}`;
}

// ponytail: read-then-write, so parallel calls can undercount a little; the $1/hour Forge quota bounds the drift.
async function chat(request: Parameters<typeof rawChat>[0]): ReturnType<typeof rawChat> {
  const key = spendKey();
  const spent = (await kvs.get<number>(key)) ?? 0;
  if (spent >= LLM_MONTHLY_CAP_USD) throw new Error('Monthly AI budget reached');
  const response = await rawChat(request);
  const [inRate, outRate] = PRICE[request.model] ?? [5, 25];
  const usage = response?.usage;
  const cost = ((usage?.input_tokens ?? 0) * inRate + (usage?.output_tokens ?? 0) * outRate) / 1_000_000;
  if (cost > 0) await kvs.set(key, ((await kvs.get<number>(key)) ?? 0) + cost);
  return response;
}

export type FaultCodeOption = { code: string; label?: string };

export type GapFillResult =
  | { ok: true; facts: UntrustedExtraction; ms: number; usage: Usage | null }
  | { ok: false; error: string; ms: number };

export type BriefResult =
  | { ok: true; text: string; ms: number; usage: Usage | null }
  | { ok: false; error: string; ms: number };

function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

function llmError(err: unknown): string {
  const context = isRecord(err) ? err.context : undefined;
  const responseText = isRecord(context) ? context.responseText : undefined;
  if (typeof responseText === 'string' && responseText.length > 0) return responseText;
  if (responseText !== undefined && responseText !== null) {
    try {
      return JSON.stringify(responseText);
    } catch {
      // Fall through to the error message.
    }
  }
  return err instanceof Error ? err.message : String(err);
}

function usageOf(response: { usage?: Usage } | null | undefined): Usage | null {
  return response && response.usage ? response.usage : null;
}

// arguments is an object on the typed response and a string on some runtimes.
function toolArguments(response: unknown): { value: Record<string, unknown> } | { error: string } {
  const choice = isRecord(response) && Array.isArray(response.choices) ? response.choices[0] : null;
  const message = isRecord(choice) ? choice.message : null;
  const calls = isRecord(message) && Array.isArray(message.tool_calls) ? message.tool_calls : null;
  const call = calls ? calls[0] : null;
  const fn = isRecord(call) ? call.function : null;
  const args = isRecord(fn) ? fn.arguments : undefined;
  if (typeof args === 'string') {
    try {
      const parsed: unknown = JSON.parse(args);
      if (!isRecord(parsed)) return { error: 'tool arguments were not an object' };
      return { value: parsed };
    } catch {
      return { error: 'tool arguments were not valid JSON' };
    }
  }
  if (isRecord(args)) return { value: args };
  return { error: 'model did not return tool arguments' };
}

// content is a string, or an array of {type:'text', text} parts.
function messageText(response: unknown): string {
  const choice = isRecord(response) && Array.isArray(response.choices) ? response.choices[0] : null;
  const message = isRecord(choice) ? choice.message : null;
  const content = isRecord(message) ? message.content : '';
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  return content.map((part) => (
    isRecord(part) && part.type === 'text' && typeof part.text === 'string' ? part.text : ''
  )).join('');
}

function labelledCodes(faultCodes: FaultCodeOption[]): string {
  const parts = faultCodes.map((entry) => (entry.label ? `${entry.code} (${entry.label})` : entry.code));
  return parts.length > 0 ? parts.join('; ') : 'none configured';
}

function faultEnum(faultCodes: FaultCodeOption[]): (string | null)[] {
  const codes: string[] = [];
  for (const entry of faultCodes) {
    if (!codes.includes(entry.code)) codes.push(entry.code);
  }
  return [...codes, null];
}

function factsParameters(faultCodes: FaultCodeOption[]): Record<string, unknown> {
  const listed = labelledCodes(faultCodes);
  return {
    type: 'object',
    additionalProperties: false,
    required: ['serial', 'batch', 'faultCode'],
    properties: {
      serial: { type: ['string', 'null'] },
      batch: { type: ['string', 'null'] },
      faultCode: {
        type: ['string', 'null'],
        enum: faultEnum(faultCodes),
        description: `Fault code the customer text states. Allowed codes: ${listed}. Use null when none of these is stated.`,
      },
    },
  };
}

function token(value: unknown): string {
  if (typeof value !== 'string') return '';
  const trimmed = value.trim();
  // A phrase is customer prose, not a serial or a lot id. Do not glue the words together.
  if (trimmed.length === 0 || /\s/.test(trimmed)) return '';
  return trimmed.toUpperCase();
}

function validateFacts(raw: Record<string, unknown>, faultCodes: FaultCodeOption[]): UntrustedExtraction {
  const allowed = new Set(faultCodes.map((entry) => entry.code));
  const serialToken = token(raw.serial);
  const batchToken = token(raw.batch);
  const serial = SERIAL_RE.test(serialToken) ? serialToken : null;
  const batch = BATCH_RE.test(batchToken) ? batchToken : null;
  const faultCode = typeof raw.faultCode === 'string' && allowed.has(raw.faultCode) ? raw.faultCode : null;
  return { serial, batch, faultCode };
}

function withTimeout<T>(work: Promise<T>, timeoutMs: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => reject(new Error('timeout')), timeoutMs);
  });
  return Promise.race([work, timeout]).finally(() => {
    if (timer) clearTimeout(timer);
  });
}

/** One short call. A timeout or any failure means the model is not reachable. */
export async function pingLlm(timeoutMs = 2500): Promise<boolean> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    await Promise.race([
      chat({
        model: 'claude-haiku-5-5',
        max_completion_tokens: 1,
        messages: [{ role: 'user', content: 'ok' }],
      }),
      new Promise<never>((_resolve, reject) => {
        timer = setTimeout(() => reject(new Error('timeout')), timeoutMs);
      }),
    ]);
    return true;
  } catch {
    return false;
  } finally {
    if (timer) clearTimeout(timer);
  }
}

export async function gapFill(
  text: { summary?: string; description?: string } | null | undefined,
  faultCodes: FaultCodeOption[],
  timeoutMs = MODEL_TIMEOUT_MS,
): Promise<GapFillResult> {
  const started = Date.now();
  const summary = text && typeof text.summary === 'string' ? text.summary : '';
  const description = text && typeof text.description === 'string' ? text.description : '';
  const codes = Array.isArray(faultCodes) ? faultCodes : [];
  try {
    const response = await withTimeout(chat({
      model: 'claude-haiku-5-5',
      max_completion_tokens: 400,
      messages: [
        {
          role: 'system',
          content: 'Extract only what the customer text states. Never invent. Use null when a fact is absent.',
        },
        {
          role: 'user',
          content: `Summary:\n${summary}\n\nDescription:\n${description}`,
        },
      ],
      tools: [
        {
          type: 'function',
          function: {
            name: 'record_rma_facts',
            description: `Record RMA facts that the customer text states. Fault codes, with labels: ${labelledCodes(codes)}.`,
            parameters: factsParameters(codes),
          },
        },
      ],
      tool_choice: { type: 'function', function: { name: 'record_rma_facts' } },
    }), timeoutMs);
    const parsed = toolArguments(response);
    if ('error' in parsed) {
      return { ok: false, error: parsed.error, ms: Date.now() - started };
    }
    return {
      ok: true,
      facts: validateFacts(parsed.value, codes),
      ms: Date.now() - started,
      usage: usageOf(response),
    };
  } catch (err) {
    return { ok: false, error: llmError(err), ms: Date.now() - started };
  }
}

/** Drops source/confidence so the model cannot parrot extraction metadata. */
function factsOnly(facts: unknown): unknown {
  if (!isRecord(facts)) return facts ?? null;
  const copy: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(facts)) {
    if (key === 'source' || key === 'confidence') continue;
    copy[key] = value;
  }
  return copy;
}

export async function evidenceRequestWording(facts: ChaseFacts, timeoutMs = MODEL_TIMEOUT_MS): Promise<BriefResult> {
  const started = Date.now();
  const ask = facts.ask.map((key) => EVIDENCE_LABEL[key]);
  try {
    const response = await withTimeout(chat({
      model: 'claude-haiku-5-5',
      max_completion_tokens: 400,
      messages: [
        {
          role: 'system',
          content: 'Write a polite customer reply. Only ask for the listed items. Never mention money, policies, other customers, lots or defects. Maximum 120 words.',
        },
        {
          role: 'user',
          content: JSON.stringify({ product: facts.product, serial: facts.serial || null, ask }),
        },
      ],
    }), timeoutMs);
    return {
      ok: true,
      text: messageText(response),
      ms: Date.now() - started,
      usage: usageOf(response),
    };
  } catch (err) {
    return { ok: false, error: llmError(err), ms: Date.now() - started };
  }
}

export async function briefWording(facts: unknown, timeoutMs = MODEL_TIMEOUT_MS): Promise<BriefResult> {
  const started = Date.now();
  try {
    const response = await withTimeout(chat({
      model: 'claude-sonnet-5-5',
      max_completion_tokens: 300,
      messages: [
        {
          role: 'system',
          content: 'Write exactly 3 short sentences summarising the given JSON facts for a quality engineer. Do not add facts that are not in the JSON.',
        },
        {
          role: 'user',
          content: JSON.stringify(factsOnly(facts)),
        },
      ],
    }), timeoutMs);
    return {
      ok: true,
      text: messageText(response),
      ms: Date.now() - started,
      usage: usageOf(response),
    };
  } catch (err) {
    return { ok: false, error: llmError(err), ms: Date.now() - started };
  }
}
