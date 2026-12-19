import assert from 'node:assert/strict';
import { test } from 'node:test';
import * as z from 'zod';
import { GatewayError, ZERO_USAGE, type JsonRequest, type TextRequest } from './model-gateway.ts';
import { createScriptedGateway } from './scripted-gateway.ts';

function textRequest(prompt: string, label = 'el_1_1'): TextRequest {
  return { stage: 'annotate', label, model: 'claude-haiku-5-5', maxTokens: 256, prompt };
}

const answerSchema = z.object({ answer: z.number() });

function jsonRequest(prompt: string): JsonRequest<{ answer: number }> {
  return { ...textRequest(prompt, 'outline'), stage: 'outline', schemaName: 'answer', schema: answerSchema };
}

async function codeOfRejection(promise: Promise<unknown>): Promise<GatewayError> {
  try {
    await promise;
  } catch (error) {
    assert.ok(error instanceof GatewayError);
    return error;
  }
  assert.fail('expected the request to be rejected');
}

test('answers a request whose prompt matches exactly', async () => {
  const gateway = createScriptedGateway([
    { prompt: 'p1', reply: 'text reply' },
    { prompt: 'p2', reply: { answer: 7 } },
  ]);

  const text = await gateway.sendText(textRequest('p1'));
  const json = await gateway.sendJson(jsonRequest('p2'));

  assert.deepEqual(text, { value: 'text reply', usage: ZERO_USAGE, fromCache: false });
  assert.deepEqual(json, { value: { answer: 7 }, usage: ZERO_USAGE, fromCache: false });
  assert.equal(gateway.name, 'scripted');
});

test('a prompt with no scripted reply is no_scripted_reply and names the stage and label', async () => {
  const gateway = createScriptedGateway([{ prompt: 'p1', reply: 'x' }]);

  const error = await codeOfRejection(gateway.sendText(textRequest('other', 'el_9_9')));

  assert.equal(error.code, 'no_scripted_reply');
  assert.equal(error.requestLabel, 'el_9_9');
  assert.match(error.message, /annotate/);
  assert.match(error.message, /el_9_9/);
});

test('two identical prompts get their replies in order', async () => {
  const gateway = createScriptedGateway([
    { prompt: 'same', reply: 'first' },
    { prompt: 'same', reply: 'second' },
  ]);

  const first = await gateway.sendText(textRequest('same'));
  const second = await gateway.sendText(textRequest('same'));
  const third = await codeOfRejection(gateway.sendText(textRequest('same')));

  assert.equal(first.value, 'first');
  assert.equal(second.value, 'second');
  assert.equal(third.code, 'no_scripted_reply');
});

test('a scripted JSON reply that fails the schema is invalid_reply', async () => {
  const gateway = createScriptedGateway([{ prompt: 'p', reply: { answer: 'not a number' } }]);

  const error = await codeOfRejection(gateway.sendJson(jsonRequest('p')));

  assert.equal(error.code, 'invalid_reply');
  assert.equal(error.requestLabel, 'outline');
});

test('failWith gives that error code', async () => {
  const gateway = createScriptedGateway([{ prompt: 'p', failWith: 'provider_error' }]);

  const error = await codeOfRejection(gateway.sendText(textRequest('p', 'el_2_1')));

  assert.equal(error.code, 'provider_error');
  assert.equal(error.requestLabel, 'el_2_1');
});

test('received lists every request', async () => {
  const gateway = createScriptedGateway([{ prompt: 'a', reply: 'x' }]);
  const first = textRequest('a', 'one');
  const second = textRequest('missing', 'two');

  await gateway.sendText(first);
  await codeOfRejection(gateway.sendText(second));

  assert.deepEqual(gateway.received, [first, second]);
});

test('unusedCalls lists what was never asked', async () => {
  const unused = { prompt: 'never', reply: 'y' };
  const gateway = createScriptedGateway([{ prompt: 'used', reply: 'x' }, unused]);

  await gateway.sendText(textRequest('used'));

  assert.deepEqual(gateway.unusedCalls(), [unused]);
});

test('received keeps a copy, so changing a request afterwards cannot rewrite it', async () => {
  const gateway = createScriptedGateway([{ prompt: 'a', reply: 'x' }]);
  const sent = textRequest('a', 'one');

  await gateway.sendText(sent);
  sent.prompt = 'changed';

  assert.equal(gateway.received[0].prompt, 'a');
});
