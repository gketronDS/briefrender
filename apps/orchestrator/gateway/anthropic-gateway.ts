// The real model client: a thin wrapper over the Anthropic SDK. Nothing here
// decides what to ask, only how to send one request and how to name a failure.
//
// `fetch` is a required option so a test can pass a fake that does no I/O.
// Every option that could otherwise come from the environment is passed
// explicitly, so a stray ANTHROPIC_BASE_URL or ANTHROPIC_AUTH_TOKEN cannot
// redirect the key or the deck text.

import Anthropic, { APIConnectionError, APIConnectionTimeoutError, APIError } from '@anthropic-ai/sdk';
import {
  GatewayError,
  parseJsonReply,
  requestBody,
  type JsonRequest,
  type ModelGateway,
  type ModelReply,
  type TextRequest,
  type TokenUsage,
} from './model-gateway.ts';

export const ANTHROPIC_BASE_URL_DEFAULT = 'https://api.anthropic.com';
// Two minutes: with no retries, a long reply that times out has been paid for
// and is lost, so the limit leaves room for a slow answer.
export const REQUEST_TIMEOUT_MS = 120_000;

export interface AnthropicGatewayOptions {
  apiKey: string;
  fetch: typeof fetch;
  baseURL?: string;
  timeoutMs?: number;
}

interface TextAndUsage {
  text: string;
  usage: TokenUsage;
}

export function createAnthropicGateway(options: AnthropicGatewayOptions): ModelGateway {
  // The SDK silently turns an empty base URL into the real default, so a
  // configuration mistake would send the deck to the provider. Refuse it here.
  const baseURL = options.baseURL ?? ANTHROPIC_BASE_URL_DEFAULT;
  if (!baseURL.startsWith('http://') && !baseURL.startsWith('https://')) {
    throw new Error('The model base URL must start with http:// or https://.');
  }

  const client = new Anthropic({
    apiKey: options.apiKey,
    baseURL,
    // The SDK merges headers from ANTHROPIC_CUSTOM_HEADERS first and explicit
    // defaultHeaders after them, so this line makes our key win over an
    // Authorization line in the environment. Other environment headers still
    // get through; the SDK has no option to leave them out.
    defaultHeaders: { Authorization: `Bearer ${options.apiKey}` },
    // Off, so ANTHROPIC_LOG=debug cannot print request options or reply bodies.
    logLevel: 'off',
    fetch: options.fetch,
    timeout: options.timeoutMs ?? REQUEST_TIMEOUT_MS,
    // One approved request is one HTTP request. A failed call is retried by
    // running the command again; the disk cache keeps the successes.
    maxRetries: 0,
    openTelemetry: false,
  });

  async function sendOnce(request: TextRequest): Promise<TextAndUsage> {
    const body = requestBody(request);

    let message;
    try {
      message = await client.messages.create(body);
    } catch (error) {
      throw gatewayErrorFromSendFailure(error, request);
    }

    // Check the shape before reading it: a reply body that parsed but is not
    // a message must not die with a TypeError.
    if (!hasMessageShape(message)) {
      throw new GatewayError(
        'invalid_reply',
        `The reply to request "${request.label}" did not have the expected content and usage.`,
        { requestLabel: request.label },
      );
    }

    // The token counts are checked before anything else: a reply with counts
    // that are not usable numbers cannot be costed, so it carries no usage.
    const usage = readUsage(message.usage);
    if (usage === null) {
      throw new GatewayError(
        'invalid_reply',
        `The reply to request "${request.label}" cannot be costed: its token counts are not usable numbers.`,
        { requestLabel: request.label },
      );
    }
    // From here on a message has arrived, so it has been billed: every
    // failure below carries this usage, and the budget guard counts it.

    if (message.stop_reason === 'refusal') {
      throw new GatewayError('refused', `The model refused request "${request.label}".`, {
        requestLabel: request.label,
        usage,
      });
    }
    if (message.stop_reason === 'max_tokens') {
      throw new GatewayError(
        'invalid_reply',
        `The reply to request "${request.label}" was cut off at ${request.maxTokens} tokens.`,
        { requestLabel: request.label, usage },
      );
    }

    const firstBlock = message.content[0];
    if (firstBlock === undefined || firstBlock.type !== 'text') {
      throw new GatewayError(
        'invalid_reply',
        `The reply to request "${request.label}" did not start with text.`,
        { requestLabel: request.label, usage },
      );
    }
    return { text: firstBlock.text, usage };
  }

  return {
    name: 'anthropic',

    async sendText(request: TextRequest): Promise<ModelReply<string>> {
      const { text, usage } = await sendOnce(request);
      return { value: text, usage, fromCache: false };
    },

    async sendJson<T>(request: JsonRequest<T>): Promise<ModelReply<T>> {
      const { text, usage } = await sendOnce(request);
      return { value: parseBilledJsonReply(request, text, usage), usage, fromCache: false };
    },
  };
}

// `parseJsonReply` knows nothing about billing. A reply that arrived but cannot
// be used was still paid for, so the error is rebuilt with the usage attached.
function parseBilledJsonReply<T>(request: JsonRequest<T>, replyText: string, usage: TokenUsage): T {
  try {
    return parseJsonReply(request, replyText);
  } catch (error) {
    if (!(error instanceof GatewayError)) throw error;
    throw new GatewayError(error.code, error.message, {
      cause: error.cause,
      requestLabel: request.label,
      usage,
    });
  }
}

function isWholeNumberOfZeroOrMore(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0;
}

// The API reports the two cache counts as null (or leaves them out) when
// caching was not used, which means 0. Any other value that is not a whole
// number of 0 or more makes the whole usage unusable (null).
function readUsage(rawUsage: object): TokenUsage | null {
  const usage = rawUsage as Record<string, unknown>;
  const cacheRead = usage.cache_read_input_tokens ?? 0;
  const cacheWrite = usage.cache_creation_input_tokens ?? 0;
  const counts = [usage.input_tokens, usage.output_tokens, cacheRead, cacheWrite];
  if (!counts.every(isWholeNumberOfZeroOrMore)) return null;
  return {
    inputTokens: usage.input_tokens as number,
    outputTokens: usage.output_tokens as number,
    cacheReadTokens: cacheRead as number,
    cacheWriteTokens: cacheWrite as number,
  };
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

function hasMessageShape(message: unknown): boolean {
  if (!isObject(message)) return false;
  if (!Array.isArray(message.content) || message.content.length === 0) return false;
  const usage = message.usage;
  return isObject(usage) && typeof usage.input_tokens === 'number' && typeof usage.output_tokens === 'number';
}

// Order matters: a timeout is a kind of connection error, and a connection
// error is a kind of API error, so the most specific check comes first.
// Messages never include the SDK's text, which can echo a response body;
// the SDK error travels in `cause` instead.
function gatewayErrorFromSendFailure(error: unknown, request: TextRequest): GatewayError {
  const label = request.label;
  if (error instanceof GatewayError) return error;
  if (error instanceof APIConnectionTimeoutError) {
    return new GatewayError('timeout', `Request "${label}" got no answer in time.`, {
      cause: error,
      requestLabel: label,
    });
  }
  if (error instanceof APIConnectionError) {
    return new GatewayError('network_error', `Request "${label}" could not reach the model service.`, {
      cause: error,
      requestLabel: label,
    });
  }
  if (error instanceof APIError) {
    const statusText = error.status === undefined ? 'no HTTP status' : `HTTP ${error.status}`;
    return new GatewayError('provider_error', `The model service answered request "${label}" with ${statusText}.`, {
      cause: error,
      requestLabel: label,
    });
  }
  // A 200 whose body is not JSON surfaces as a SyntaxError from the SDK.
  if (error instanceof SyntaxError) {
    return new GatewayError('invalid_reply', `The reply to request "${label}" could not be read as JSON.`, {
      cause: error,
      requestLabel: label,
    });
  }
  return new GatewayError('provider_error', `Request "${label}" failed in an unexpected way.`, {
    cause: error,
    requestLabel: label,
  });
}
