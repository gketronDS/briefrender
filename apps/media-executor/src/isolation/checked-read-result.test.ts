import assert from 'node:assert/strict';
import { test } from 'node:test';
import { decomposePptx } from '../decompose-pptx.ts';
import { assetRefFor } from '../pptx/assets.ts';
import { FIXTURE_DECK_NAMES, readFixtureDeck } from '../testing/fixture-decks.ts';
import { withTempDir } from '../testing/temp-dir.ts';
import { checkReadAnswer } from './checked-read-result.ts';
import { answerReadRequest } from './read-file-task.ts';
import { decodeMessage, encodeMessage } from './read-task-format.ts';

const FILENAME = 'deck.pptx';

function askToRead(bytes: Uint8Array, filename = FILENAME): Promise<Buffer> {
  return answerReadRequest(encodeMessage({ filename, render_slide_images: false }, [bytes]));
}

for (const name of FIXTURE_DECK_NAMES) {
  test(`${name}: the answer passes its checks and holds the deck a direct read gives`, async () => {
    const bytes = await readFixtureDeck(name);
    const checked = checkReadAnswer(await askToRead(bytes), { bytes, filename: FILENAME });
    assert.equal(checked.status, 'read');
    await withTempDir(async (outputDir) => {
      const direct = await decomposePptx(bytes, FILENAME, { outputDir, renderSlideImages: false });
      assert.deepEqual(checked.deck, direct.deck);
    });
  });
}

test('a file that is no deck is refused, and so is a damaged one', async () => {
  const notADeck = new TextEncoder().encode('hello');
  const unknown = checkReadAnswer(await askToRead(notADeck), { bytes: notADeck, filename: FILENAME });
  assert.deepEqual([unknown.status, 'code' in unknown && unknown.code], ['refused', 'unknown_format']);

  const damaged = new Uint8Array([0x50, 0x4b, 0x03, 0x04, 1, 2, 3]);
  const refused = checkReadAnswer(await askToRead(damaged), { bytes: damaged, filename: FILENAME });
  assert.deepEqual([refused.status, 'code' in refused && refused.code], ['refused', 'not_a_zip']);
});

// What a container taken over by a hostile file could answer. Each case changes a good answer.
interface Answer {
  header: { status: string; slide_images: unknown; files: { path: string; size: number }[] };
  // deck.json first, then the pictures, as in the header.
  bodies: Uint8Array[];
}
type DeckJson = { source: Record<string, unknown>; elements: Record<string, { raster: Record<string, unknown> | null }> };

function changeDeck(answer: Answer, change: (deck: DeckJson) => void): void {
  const deck = JSON.parse(Buffer.from(answer.bodies[0] as Uint8Array).toString('utf8')) as DeckJson;
  change(deck);
  const changed = Buffer.from(JSON.stringify(deck));
  answer.bodies[0] = changed;
  (answer.header.files[0] as { size: number }).size = changed.length;
}

function firstRaster(deck: DeckJson): Record<string, unknown> {
  const raster = Object.values(deck.elements).find((element) => element.raster !== null)?.raster;
  assert.ok(raster);
  return raster;
}

// Gives one picture another name, both in the list of files and in every place in the deck.
function renamePicture(answer: Answer, newPath: string): void {
  const file = answer.header.files[1] as { path: string };
  const oldPath = file.path;
  file.path = newPath;
  changeDeck(answer, (deck) => {
    for (const element of Object.values(deck.elements)) {
      if (element.raster?.path === oldPath) {
        element.raster.path = newPath;
      }
    }
  });
}

const HOSTILE_ANSWERS: Record<string, (answer: Answer) => void> = {
  'a picture named to land outside the folder': (answer) => renamePicture(answer, '../../outside.png'),
  'a picture with an absolute name': (answer) => renamePicture(answer, '/etc/cron.d/job'),
  'a picture that would replace deck.json': (answer) => renamePicture(answer, 'assets/../deck.json'),
  'other bytes under a picture name': (answer) => {
    const picture = answer.bodies[1] as Uint8Array;
    answer.bodies[1] = new Uint8Array(picture.length);
  },
  'a file the deck does not name': (answer) => {
    const extra = new Uint8Array([1, 2, 3]);
    answer.header.files.push({ path: assetRefFor(extra, 'image/png').path as string, size: extra.length });
    answer.bodies.push(extra);
  },
  'a picture that was not sent': (answer) => {
    answer.header.files.pop();
    answer.bodies.pop();
  },
  'a web address on a picture': (answer) => changeDeck(answer, (deck) => (firstRaster(deck).url = 'http://169.254.169.254/')),
  'the deck of another file': (answer) => changeDeck(answer, (deck) => (deck.source.sha256 = '0'.repeat(64))),
  'the same file twice': (answer) => {
    answer.header.files.push(answer.header.files[1] as { path: string; size: number });
    answer.bodies.push(answer.bodies[1] as Uint8Array);
  },
  'fewer bytes than listed': (answer) => answer.bodies.pop(),
  'terminal codes in a reason': (answer) => (answer.header.slide_images = { status: 'unavailable', reason: '\u001b[2J', detail: '' }),
  'slide pictures reported but missing': (answer) => (answer.header.slide_images = { status: 'rendered', widthPx: 1920, heightPx: 1080 }),
  'an unknown status': (answer) => (answer.header.status = 'fine'),
};

test('every changed answer is turned down', async (t) => {
  const bytes = await readFixtureDeck('groups-and-pictures');
  const goodAnswer = await askToRead(bytes);
  for (const [name, change] of Object.entries(HOSTILE_ANSWERS)) {
    await t.test(name, () => {
      const { header, body } = decodeMessage(goodAnswer);
      const answer: Answer = { header: header as Answer['header'], bodies: [] };
      let position = 0;
      for (const { size } of answer.header.files) {
        answer.bodies.push(body.subarray(position, position + size));
        position += size;
      }
      change(answer);
      const changed = encodeMessage(answer.header as Parameters<typeof encodeMessage>[0], answer.bodies);
      assert.throws(() => checkReadAnswer(changed, { bytes, filename: FILENAME }));
    });
  }
});

test('an answer that is not a message at all is turned down', () => {
  const original = { bytes: new Uint8Array(), filename: FILENAME };
  for (const text of ['', 'no newline', 'not json\n', 'null\n']) {
    assert.throws(() => checkReadAnswer(Buffer.from(text), original));
  }
});
