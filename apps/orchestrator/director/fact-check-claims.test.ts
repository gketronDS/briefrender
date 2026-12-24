import assert from 'node:assert/strict';
import { test } from 'node:test';
import { parseVideoPlan } from '../../../packages/contracts/src/video-plan.ts';
import { evidenceById } from './fact-check-claims.ts';
import { checkPlan } from './fact-check.ts';

// Two elements whose evidence has the same id; the scene's sentence repeats `narration`.
function planWithRepeatedId(narration: string) {
  const element = (id: string, text: string) => ({
    id, kind: 'text', bbox: { x: 0, y: 0, w: 1, h: 1 }, content_hash: 'h', evidence: [{ id: 'same', kind: 'text', text }],
  });
  const scene = { id: 's', source_unit_id: 'u', narration: { text: narration }, duration: 1 };
  const elements = { first: element('first', 'Zebras eat grass'), second: element('second', 'Lions sleep all day') };
  return parseVideoPlan({ id: 'p', job_id: 'j', deck_id: 'd', total_duration: 1, scenes: [scene], elements });
}

test('of two pieces of evidence with one id, only the later one counts, as in the reference', () => {
  assert.equal(evidenceById(planWithRepeatedId('')).get('same')?.text, 'Lions sleep all day');
  assert.equal(checkPlan(planWithRepeatedId('Lions sleep all day.')).unsupported_claims.length, 0);
  assert.equal(checkPlan(planWithRepeatedId('Zebras eat grass.')).unsupported_claims.length, 1);
});
