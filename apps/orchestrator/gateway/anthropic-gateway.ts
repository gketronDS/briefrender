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
export const REQUEST_TIMEOUT_MS = 60_000;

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
  const client = new Anthropic({
    apiKey: options.apiKey,
    baseURL: options.baseURL ?? ANTHROPIC_BASE_URL_DEFAULT,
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
      throw gatewayErrorFromSdkError(error, request);
    }

    if (message.stop_reason === 'refusal') {
      throw new GatewayError('refused', `The model refused request "${request.label}".`, {
        requestLabel: request.label,
      });
    }
    if (message.stop_reason === 'max_tokens') {
      throw new GatewayError(
        'invalid_reply',
        `The reply to request "${request.label}" was cut off at ${request.maxTokens} tokens.`,
        { requestLabel: request.label },
      );
    }

    const firstBlock = message.content[0];
    if (firstBlock === undefined || firstBlock.type !== 'text') {
      throw new GatewayError(
        'invalid_reply',
        `The reply to request "${request.label}" did not start with text.`,
        { requestLabel: request.label },
      );
    }

    // The API reports cache counts as null when caching was not used.
    const usage: TokenUsage = {
      inputTokens: message.usage.input_tokens,
      outputTokens: message.usage.output_tokens,
      cacheReadTokens: message.usage.cache_read_input_tokens ?? 0,
      cacheWriteTokens: message.usage.cache_creation_input_tokens ?? 0,
    };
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
      const value = parseJsonReply(request, text);
      return { value, usage, fromCache: false };
    },
  };
}

// Order matters: a timeout is a kind of connection error, and a connection
// error is a kind of API error, so the most specific check comes first.
// Messages never include the SDK's text, which can echo a response body;
// the SDK error travels in `cause` instead.
function gatewayErrorFromSdkError(error: unknown, request: TextRequest): unknown {
  const label = request.label;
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
    return new GatewayError(
      'provider_error',
      `The model service answered request "${label}" with HTTP ${error.status}.`,
      { cause: error, requestLabel: label },
    );
  }
  return error;
}
