// The one interface every model call goes through. Planning stages take a
// `ModelGateway` as an argument, so a test can hand them a scripted stand-in
// and a real run can hand them the Anthropic client without the stages
// knowing the difference.

import { createHash } from 'node:crypto';
import { zodOutputFormat } from '@anthropic-ai/sdk/helpers/zod';
import type * as z from 'zod';

export type PlanStage = 'annotate' | 'outline' | 'narration';
// The steps before the plan, which turn a source into a story (apps/orchestrator/story).
export type StoryStage = 'story.select' | 'story.propose' | 'story.check';
export type ModelStage = StoryStage | PlanStage;

// Which prompt template a request was filled from. The id and version are
// the constants kept next to the template.
export interface PromptTemplateRef {
  id: string;
  version: string;
}

export interface TextRequest {
  stage: ModelStage;
  // For messages and records only, never sent: 'el_1_2', 'outline', 'scn_02', 'scn_02 retry'.
  label: string;
  model: string;
  maxTokens: number;
  prompt: string;
  // For traces only, like the label: requestBody leaves it out, so it is never sent and
  // changes neither the reply cache's key nor the preview's digest.
  promptTemplate?: PromptTemplateRef;
}

export interface JsonRequest<T> extends TextRequest {
  schemaName: string;
  schema: z.ZodType<T>;
}

export interface TokenUsage {
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
}

export const ZERO_USAGE: TokenUsage = {
  inputTokens: 0,
  outputTokens: 0,
  cacheReadTokens: 0,
  cacheWriteTokens: 0,
};

export interface ModelReply<T> {
  value: T;
  usage: TokenUsage;
  fromCache: boolean;
}

export interface ModelGateway {
  readonly name: 'scripted' | 'free-stand-in' | 'sizing' | 'anthropic';
  sendText(request: TextRequest): Promise<ModelReply<string>>;
  sendJson<T>(request: JsonRequest<T>): Promise<ModelReply<T>>;
}

export type GatewayErrorCode =
  | 'no_scripted_reply'
  | 'invalid_reply'
  | 'refused'
  | 'provider_error'
  | 'timeout'
  | 'network_error'
  | 'cache_corrupt'
  | 'cache_write_failed'
  | 'over_approved_budget'
  | 'too_large'
  | 'unknown_model'
  | 'invalid_request'
  // From durable-gateway.ts: it was sent before, and what became of it is not known.
  | 'answer_missing'
  // The job was cancelled, or its worker is being shut down.
  | 'stopped';

// A typed error with a code callers can branch on and a plain sentence that
// can be shown to a person. `options.cause` carries a library's technical reason.
export class GatewayError extends Error {
  readonly code: GatewayErrorCode;
  readonly requestLabel: string | null;
  // Set when a reply arrived and was billed before the failure: the tokens it
  // used. Null when nothing is known about what the failed request cost.
  readonly usage: TokenUsage | null;

  constructor(
    code: GatewayErrorCode,
    message: string,
    options?: ErrorOptions & { requestLabel?: string; usage?: TokenUsage | null },
  ) {
    super(message, options);
    this.name = 'GatewayError';
    this.code = code;
    this.requestLabel = options?.requestLabel ?? null;
    this.usage = options?.usage ?? null;
  }
}

// Errors raised before a request is handed to a provider: the request cost
// nothing and used no tokens. Every other error may have reached the provider.
const CODES_RAISED_BEFORE_SENDING: readonly GatewayErrorCode[] = [
  'no_scripted_reply',
  'cache_corrupt',
  'over_approved_budget',
  'too_large',
  'unknown_model',
  'invalid_request',
  'answer_missing',
  'stopped',
];

export function failedBeforeSending(error: unknown): boolean {
  return error instanceof GatewayError && CODES_RAISED_BEFORE_SENDING.includes(error.code);
}

// The exact Messages API body this code sends for a request.
export interface MessagesRequestBody {
  model: string;
  max_tokens: number;
  messages: [{ role: 'user'; content: [{ type: 'text'; text: string }] }];
  output_config?: { format: { type: 'json_schema'; schema: Record<string, unknown> } };
}

export function isJsonRequest(request: TextRequest): request is JsonRequest<unknown> {
  return 'schema' in request;
}

export function requestBody(request: TextRequest): MessagesRequestBody {
  // Checked here because the cost guard, the cache key and the Anthropic
  // gateway all build the body through this function, and `max_tokens` goes
  // straight into the cost ceiling: NaN or a negative number would break it.
  if (!Number.isInteger(request.maxTokens) || request.maxTokens <= 0) {
    throw new GatewayError(
      'invalid_request',
      `The request "${request.label}" asks for at most ${request.maxTokens} output tokens. That must be a whole number above 0.`,
      { requestLabel: request.label },
    );
  }
  const body: MessagesRequestBody = {
    model: request.model,
    max_tokens: request.maxTokens,
    messages: [{ role: 'user', content: [{ type: 'text', text: request.prompt }] }],
  };
  if (isJsonRequest(request)) {
    // The SDK helper turns the zod schema into JSON Schema the API accepts
    // (every field required, no extra properties). Only its `.schema` is used:
    // this code parses the reply itself, so a bad reply gets our error type.
    const outputFormat = zodOutputFormat(request.schema);
    body.output_config = { format: { type: 'json_schema', schema: outputFormat.schema } };
  }
  return body;
}

// JSON with keys sorted at every depth and no whitespace, so equal values give
// equal text (the cache key and the preview digest are hashes of this text).
export function canonicalJson(value: unknown): string {
  if (value === null) return 'null';
  if (typeof value === 'string' || typeof value === 'boolean') return JSON.stringify(value);
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) throw new Error(`canonicalJson cannot write the number ${value}`);
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    // `.map` skips holes, which would hide a sparse array, so check each index.
    const items: string[] = [];
    for (let index = 0; index < value.length; index += 1) {
      if (!(index in value)) throw new Error('canonicalJson cannot write a sparse array');
      items.push(canonicalJson(value[index]));
    }
    return `[${items.join(',')}]`;
  }
  if (typeof value === 'object') {
    // A Date, Map or class instance would silently become {} or lose data.
    const prototype = Object.getPrototypeOf(value);
    if (prototype !== Object.prototype && prototype !== null) {
      throw new Error('canonicalJson only writes plain objects and arrays');
    }
    const sortedKeys = Object.keys(value).sort();
    const members = sortedKeys.map((key) => {
      const memberValue = (value as Record<string, unknown>)[key];
      return `${JSON.stringify(key)}:${canonicalJson(memberValue)}`;
    });
    return `{${members.join(',')}}`;
  }
  // undefined, functions, symbols and bigints have no JSON form.
  throw new Error(`canonicalJson cannot write a value of type ${typeof value}`);
}

export function sha256Hex(text: string): string {
  return createHash('sha256').update(text, 'utf8').digest('hex');
}

// Parse the reply text as JSON, then check it against the request's schema.
export function parseJsonReply<T>(request: JsonRequest<T>, replyText: string): T {
  let parsedJson: unknown;
  try {
    parsedJson = JSON.parse(replyText);
  } catch (error) {
    throw new GatewayError(
      'invalid_reply',
      `The reply to request "${request.label}" was not valid JSON.`,
      { cause: error, requestLabel: request.label },
    );
  }

  const checked = request.schema.safeParse(parsedJson);
  if (!checked.success) {
    throw new GatewayError(
      'invalid_reply',
      `The reply to request "${request.label}" did not match the expected shape (${request.schemaName}).`,
      { cause: checked.error, requestLabel: request.label },
    );
  }
  return checked.data;
}
