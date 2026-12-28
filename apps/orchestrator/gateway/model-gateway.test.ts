import assert from 'node:assert/strict';
import { test } from 'node:test';
import * as z from 'zod';
import {
  GatewayError,
  failedBeforeSending,
  canonicalJson,
  parseJsonReply,
  requestBody,
  sha256Hex,
  type JsonRequest,
  type TextRequest,
} from './model-gateway.ts';

const textRequest: TextRequest = {
  stage: 'annotate',
  label: 'el_1_2',
  model: 'claude-haiku-5-5',
  maxTokens: 256,
  prompt: 'Describe this chart.',
};

const sentencesSchema = z.object({ sentences: z.array(z.string()) });

const jsonRequest: JsonRequest<{ sentences: string[] }> = {
  ...textRequest,
  stage: 'narration',
  label: 'scn_02',
  schemaName: 'narration',
  schema: sentencesSchema,
};

function assertInvalidReply(run: () => unknown): void {
  assert.throws(run, (error: unknown) => {
    assert.ok(error instanceof GatewayError);
    assert.equal(error.code, 'invalid_reply');
    assert.equal(error.requestLabel, 'scn_02');
    return true;
  });
}

test('requestBody puts the prompt in one text block and adds no schema text', () => {
  const body = requestBody(textRequest);

  assert.equal(body.model, 'claude-haiku-5-5');
  assert.equal(body.max_tokens, 256);
  assert.equal(body.messages[0].role, 'user');
  assert.equal(body.messages[0].content[0].type, 'text');
  assert.equal(body.messages[0].content[0].text, textRequest.prompt);
  assert.equal('output_config' in body, false);
});

test('requestBody of a JSON request carries the zod schema as output_config', () => {
  const body = requestBody(jsonRequest);

  assert.equal(body.output_config?.format.type, 'json_schema');
  assert.deepEqual(body.output_config?.format.schema.required, ['sentences']);
  assert.equal(body.messages[0].content[0].text, jsonRequest.prompt);
});

test('canonicalJson sorts keys at every depth', () => {
  const text = canonicalJson({ b: 1, a: { d: 2, c: [3, { f: 1, e: 2 }] } });
  assert.equal(text, '{"a":{"c":[3,{"e":2,"f":1}],"d":2},"b":1}');
});

test('canonicalJson refuses undefined and NaN', () => {
  assert.throws(() => canonicalJson({ a: undefined }));
  assert.throws(() => canonicalJson(undefined));
  assert.throws(() => canonicalJson({ a: Number.NaN }));
  assert.throws(() => canonicalJson([Number.POSITIVE_INFINITY]));
});

test('sha256Hex hashes the UTF-8 bytes', () => {
  assert.equal(sha256Hex('abc'), 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');
});

test('parseJsonReply returns the value when the text matches the schema', () => {
  const value = parseJsonReply(jsonRequest, '{"sentences":["One."]}');
  assert.deepEqual(value, { sentences: ['One.'] });
});

test('parseJsonReply refuses text that is not JSON', () => {
  assertInvalidReply(() => parseJsonReply(jsonRequest, 'not json at all'));
});

test('parseJsonReply refuses JSON that fails the schema', () => {
  assertInvalidReply(() => parseJsonReply(jsonRequest, '{"sentences":"nope"}'));
});

test('canonicalJson refuses values that are not plain JSON data', () => {
  class Point {
    x = 1;
  }
  assert.throws(() => canonicalJson(new Date(0)));
  assert.throws(() => canonicalJson(new Map([['a', 1]])));
  assert.throws(() => canonicalJson(new Point()));
  assert.throws(() => canonicalJson({ toJSON: () => 1 }));
  assert.throws(() => canonicalJson([1, , 3]));
  assert.equal(canonicalJson(Object.create(null)), '{}');
});

test('failedBeforeSending is true only for the eight codes raised before sending', () => {
  const beforeSending = ['no_scripted_reply',
    'cache_corrupt',
    'over_approved_budget',
    'too_large',
    'unknown_model',
    'invalid_request',
    'answer_missing',
    'stopped',
  ] as const;
  for (const code of beforeSending) {
    assert.equal(failedBeforeSending(new GatewayError(code, 'Refused.')), true, code);
  }
  const mayHaveReachedProvider = [
    'invalid_reply',
    'refused',
    'provider_error',
    'timeout',
    'network_error',
    'cache_write_failed',
  ] as const;
  for (const code of mayHaveReachedProvider) {
    assert.equal(failedBeforeSending(new GatewayError(code, 'Failed.')), false, code);
  }
  assert.equal(failedBeforeSending(new Error('boom')), false);
  assert.equal(failedBeforeSending('not an error'), false);
});

test('requestBody refuses a maxTokens that is not a whole number above 0', () => {
  for (const maxTokens of [Number.NaN, 0, -1, 1.5, Number.POSITIVE_INFINITY]) {
    assert.throws(
      () => requestBody({ ...textRequest, maxTokens }),
      (error) => {
        return (
          error instanceof GatewayError &&
          error.code === 'invalid_request' &&
          error.requestLabel === textRequest.label &&
          error.message.includes(`"${textRequest.label}"`) &&
          error.message.includes('That must be a whole number above 0.')
        );
      },
      String(maxTokens),
    );
  }
});
