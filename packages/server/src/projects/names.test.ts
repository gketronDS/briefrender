import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readProjectName } from './names.ts';

test('a project name is trimmed', () => {
  assert.deepEqual(readProjectName('  Quarterly review\n'), { status: 'read', name: 'Quarterly review' });
});

test('a project name has 1 to 200 characters, counted as people count them', () => {
  assert.equal(readProjectName('🎬'.repeat(200)).status, 'read');
  for (const name of ['', ' \n ', 'x'.repeat(201), '🎬'.repeat(201)]) {
    const result = readProjectName(name);
    assert.ok(result.status === 'refused' && result.refusal.code === 'invalid_name', name);
  }
});

test('a name the database cannot keep as written is refused', () => {
  for (const name of ['a\0b', 'a\ud800']) {
    assert.deepEqual(readProjectName(name), {
      status: 'refused',
      refusal: { code: 'invalid_name', message: 'The project name holds a character that cannot be saved.' },
    });
  }
});
