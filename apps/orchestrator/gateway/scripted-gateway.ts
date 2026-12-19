// A stand-in gateway for tests: it answers from a fixed list and never
// touches the network. Matching is by exact prompt text, and the first
// unused call wins, so running requests at the same time cannot change
// which reply a request gets.

import {
  GatewayError,
  ZERO_USAGE,
  type GatewayErrorCode,
  type JsonRequest,
  type ModelGateway,
  type ModelReply,
  type TextRequest,
} from './model-gateway.ts';

export type ScriptedCall =
  | { prompt: string; reply: unknown } // a string for sendText, an object for sendJson
  | { prompt: string; failWith: GatewayErrorCode };

export interface ScriptedGateway extends ModelGateway {
  // Every request, in the order received.
  readonly received: TextRequest[];
  unusedCalls(): ScriptedCall[];
}

export function createScriptedGateway(calls: ScriptedCall[]): ScriptedGateway {
  const received: TextRequest[] = [];
  const usedCalls = new Set<ScriptedCall>();

  // Take the first call with this prompt that has not answered yet.
  function takeCallFor(request: TextRequest): ScriptedCall {
    const call = calls.find((candidate) => candidate.prompt === request.prompt && !usedCalls.has(candidate));
    if (call === undefined) {
      throw new GatewayError(
        'no_scripted_reply',
        `No scripted reply is left for the ${request.stage} request "${request.label}".`,
        { requestLabel: request.label },
      );
    }
    usedCalls.add(call);
    return call;
  }

  function replyOf(request: TextRequest): unknown {
    // A copy, so a caller changing the request afterwards cannot rewrite the record.
    received.push({ ...request });
    const call = takeCallFor(request);
    if ('failWith' in call) {
      throw new GatewayError(
        call.failWith,
        `The scripted reply for the ${request.stage} request "${request.label}" is the error ${call.failWith}.`,
        { requestLabel: request.label },
      );
    }
    return call.reply;
  }

  return {
    name: 'scripted',
    received,

    async sendText(request: TextRequest): Promise<ModelReply<string>> {
      const reply = replyOf(request);
      if (typeof reply !== 'string') {
        throw new GatewayError(
          'invalid_reply',
          `The scripted reply for the text request "${request.label}" is not a string.`,
          { requestLabel: request.label },
        );
      }
      return { value: reply, usage: ZERO_USAGE, fromCache: false };
    },

    async sendJson<T>(request: JsonRequest<T>): Promise<ModelReply<T>> {
      const reply = replyOf(request);
      const checked = request.schema.safeParse(reply);
      if (!checked.success) {
        throw new GatewayError(
          'invalid_reply',
          `The scripted reply for request "${request.label}" did not match the expected shape (${request.schemaName}).`,
          { cause: checked.error, requestLabel: request.label },
        );
      }
      return { value: checked.data, usage: ZERO_USAGE, fromCache: false };
    },

    unusedCalls(): ScriptedCall[] {
      return calls.filter((call) => !usedCalls.has(call));
    },
  };
}
