import { chat } from '@forge/llm';

// 5.5 models reject temperature and top_p. Leave both off every chat() call.
const SERIAL_RE = /^[A-Z0-9-]{4,40}$/;
const FAULT_CODES = ['F01', 'F02', 'F03'];
const CONFIDENCE = ['high', 'medium', 'low'];

const FACTS_PARAMETERS = {
  type: 'object',
  additionalProperties: false,
  required: ['serial', 'batch', 'faultCode', 'faultSummary', 'confidence'],
  properties: {
    serial: { type: ['string', 'null'] },
    batch: { type: ['string', 'null'] },
    faultCode: { type: ['string', 'null'], enum: ['F01', 'F02', 'F03', null] },
    faultSummary: { type: 'string' },
    confidence: { type: 'string', enum: ['high', 'medium', 'low'] },
  },
};

function llmError(err) {
  const responseText = err && err.context && err.context.responseText;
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

function usageOf(response) {
  return response && response.usage ? response.usage : null;
}

// arguments is an object on the typed response and a string on some runtimes.
function toolArguments(response) {
  const choice = response && Array.isArray(response.choices) ? response.choices[0] : null;
  const calls = choice && choice.message && Array.isArray(choice.message.tool_calls)
    ? choice.message.tool_calls
    : null;
  const args = calls && calls[0] && calls[0].function ? calls[0].function.arguments : undefined;
  if (typeof args === 'string') {
    try {
      const parsed = JSON.parse(args);
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        return { error: 'tool arguments were not an object' };
      }
      return { value: parsed };
    } catch {
      return { error: 'tool arguments were not valid JSON' };
    }
  }
  if (args && typeof args === 'object' && !Array.isArray(args)) return { value: args };
  return { error: 'model did not return tool arguments' };
}

// content is a string, or an array of {type:'text', text} parts.
function messageText(response) {
  const choice = response && Array.isArray(response.choices) ? response.choices[0] : null;
  const content = choice && choice.message ? choice.message.content : '';
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  return content.map((part) => (
    part && part.type === 'text' && typeof part.text === 'string' ? part.text : ''
  )).join('');
}

function validateFacts(raw) {
  const serial = typeof raw.serial === 'string' && SERIAL_RE.test(raw.serial) ? raw.serial : null;
  const batch = typeof raw.batch === 'string' ? raw.batch : null;
  const faultCode = typeof raw.faultCode === 'string' && FAULT_CODES.includes(raw.faultCode)
    ? raw.faultCode
    : null;
  const faultSummary = typeof raw.faultSummary === 'string' ? raw.faultSummary : '';
  const confidence = typeof raw.confidence === 'string' && CONFIDENCE.includes(raw.confidence)
    ? raw.confidence
    : null;
  return {
    serial,
    batch,
    faultCode,
    faultSummary,
    confidence,
    source: 'llm-unconfirmed',
  };
}

export async function gapFill(input) {
  const started = Date.now();
  const summary = input && typeof input.summary === 'string' ? input.summary : '';
  const description = input && typeof input.description === 'string' ? input.description : '';
  try {
    const response = await chat({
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
            description: 'Record RMA facts that the customer text states.',
            parameters: FACTS_PARAMETERS,
          },
        },
      ],
      tool_choice: { type: 'function', function: { name: 'record_rma_facts' } },
    });
    const parsed = toolArguments(response);
    if (parsed.error) {
      return { ok: false, error: parsed.error, ms: Date.now() - started };
    }
    return {
      ok: true,
      facts: validateFacts(parsed.value),
      ms: Date.now() - started,
      usage: usageOf(response),
    };
  } catch (err) {
    return { ok: false, error: llmError(err), ms: Date.now() - started };
  }
}

export async function briefWording(facts) {
  const started = Date.now();
  try {
    const response = await chat({
      model: 'claude-sonnet-5-5',
      max_completion_tokens: 300,
      messages: [
        {
          role: 'system',
          content: 'Write exactly 3 short sentences summarising the given JSON facts for a quality engineer. Do not add facts that are not in the JSON.',
        },
        {
          role: 'user',
          content: JSON.stringify(facts ?? null),
        },
      ],
    });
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
