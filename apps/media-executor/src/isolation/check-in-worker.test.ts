import assert from 'node:assert/strict';
import { test } from 'node:test';
import { sha256Hex } from '../pptx/assets.ts';
import { readFixtureDeck } from '../testing/fixture-decks.ts';
import { checkInWorker } from './check-in-worker.ts';
import { checkReadAnswer } from './checked-read-result.ts';
import { answerReadRequest } from './read-file-task.ts';
import { encodeMessage } from './read-task-format.ts';

const original = { sha256: '', filename: 'deck.pptx' };

function answerWithDeck(deckText: string): Buffer {
  const deck = Buffer.from(deckText);
  return encodeMessage({ status: 'read', format: 'pptx', slide_images: { status: 'skipped' }, files: [{ path: 'deck.json', size: deck.length }] }, [deck]);
}

test('a good answer gives the same result as a check in this thread', async () => {
  const bytes = await readFixtureDeck('groups-and-pictures');
  const answer = await answerReadRequest(encodeMessage({ filename: 'deck.pptx', render_slide_images: false, document: null }, [bytes]));
  const file = { sha256: sha256Hex(bytes), filename: 'deck.pptx' };
  const checked = await checkInWorker(answer, file);
  const direct = checkReadAnswer(answer, file);
  assert.ok(checked.status === 'read' && direct.status === 'read');
  assert.deepEqual(checked.deck, direct.deck);
  // A Buffer arrives from the thread as a plain Uint8Array, so only the bytes are compared.
  const hashes = (pictures: { bytes: Uint8Array }[]): string[] => pictures.map((picture) => sha256Hex(picture.bytes));
  assert.ok(direct.pictures.length > 0);
  assert.deepEqual(hashes(checked.pictures), hashes(direct.pictures));
});

test('a small answer that needs gigabytes to check is turned down, and this process lives on', async () => {
  // Each empty unit makes the schema write down three problems.
  const units = Array.from({ length: 990_000 }, () => '{}').join(',');
  const answer = answerWithDeck(`{"id":"x","source":{},"elements":{},"units":[${units}]}`);
  assert.deepEqual(await checkInWorker(answer, original), { status: 'invalid' });
});

test('an interruption ends the check', async () => {
  const units = Array.from({ length: 300_000 }, () => '{}').join(',');
  const answer = answerWithDeck(`{"id":"x","source":{},"elements":{},"units":[${units}]}`);
  assert.deepEqual(await checkInWorker(answer, original, AbortSignal.timeout(100)), { status: 'interrupted' });
  assert.deepEqual(await checkInWorker(answer, original, AbortSignal.abort()), { status: 'interrupted' });
});
