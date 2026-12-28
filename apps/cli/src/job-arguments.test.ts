import assert from 'node:assert/strict';
import { test } from 'node:test';
import { parseJobArguments } from './job-arguments.ts';

test('the commands are read', () => {
  assert.deepEqual(parseJobArguments(['work']), { command: 'work' });
  assert.deepEqual(parseJobArguments(['plan', 'p1']), { command: 'plan', projectId: 'p1', how: { kind: 'price' } });
  assert.deepEqual(parseJobArguments(['plan', 'p1', '--stand-in']), { command: 'plan', projectId: 'p1', how: { kind: 'stand-in' } });
  assert.deepEqual(parseJobArguments(['plan', 'p1', '--confirm-cost', 'abc']), { command: 'plan', projectId: 'p1', how: { kind: 'paid', code: 'abc' } });
  assert.deepEqual(parseJobArguments(['stop', 'p1']), { command: 'stop', projectId: 'p1' });
  assert.deepEqual(parseJobArguments(['resume', 'p1']), { command: 'resume', projectId: 'p1', code: null });
});

test('anything else is bad usage', () => {
  // A blank code is often an unset shell variable. It must not turn into "show the price".
  const bad = [[], ['work', 'p1'], ['plan'], ['plan', 'p1', '--stand-in', '--confirm-cost', 'abc'], ['plan', 'p1', '--confirm-cost', ''], ['plan', 'p1', '--confirm-cost'], ['follow'], ['stop', 'p1', 'p2'], ['begin', 'p1']];
  for (const argv of bad) {
    assert.equal(parseJobArguments(argv), null, argv.join(' '));
  }
});
