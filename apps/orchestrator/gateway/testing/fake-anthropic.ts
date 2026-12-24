// A fake `fetch` for testing the Anthropic gateway. It answers from a function
// the test supplies, records every request, and never performs I/O: it does
// not call the real fetch, so nothing can reach a model provider.

import type { MessagesRequestBody } from '../model-gateway.ts';

export type FakeAnswer =
  | {
      text: string;
      usage?: Partial<{ input_tokens: number; output_tokens: number }>;
      stopReason?: string;
      // Set to something other than 'text' to test a reply that does not start with text.
      contentType?: string;
    }
  | { status: number };

export interface CapturedRequest {
  url: string;
  headers: Headers;
  body: MessagesRequestBody;
}

export function createFakeAnthropicFetch(answer: (body: MessagesRequestBody) => FakeAnswer): {
  fetch: typeof fetch;
  requests: CapturedRequest[];
} {
  const requests: CapturedRequest[] = [];

  const fakeFetch = async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
    const url = input instanceof Request ? input.url : String(input);
    const body = JSON.parse(String(init?.body)) as MessagesRequestBody;
    requests.push({ url, headers: new Headers(init?.headers), body });

    const fakeAnswer = answer(body);
    if ('status' in fakeAnswer) {
      const errorJson = { type: 'error', error: { type: 'overloaded_error', message: 'fake error' } };
      return new Response(JSON.stringify(errorJson), {
        status: fakeAnswer.status,
        headers: { 'content-type': 'application/json' },
      });
    }

    const contentBlock =
      fakeAnswer.contentType === undefined || fakeAnswer.contentType === 'text'
        ? { type: 'text', text: fakeAnswer.text }
        : { type: fakeAnswer.contentType, id: 'toolu_fake', name: 'fake', input: {} };
    const message = {
      id: 'msg_fake',
      type: 'message',
      role: 'assistant',
      model: body.model,
      content: [contentBlock],
      stop_reason: fakeAnswer.stopReason ?? 'end_turn',
      stop_sequence: null,
      usage: {
        input_tokens: fakeAnswer.usage?.input_tokens ?? 10,
        output_tokens: fakeAnswer.usage?.output_tokens ?? 5,
        cache_read_input_tokens: null,
        cache_creation_input_tokens: null,
      },
    };
    return new Response(JSON.stringify(message), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    });
  };

  return { fetch: fakeFetch as typeof fetch, requests };
}
