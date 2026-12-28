import assert from 'node:assert/strict';
import { test } from 'node:test';
import { decomposeFile } from '../decompose-file.ts';
import { decomposePptx } from '../decompose-pptx.ts';
import { assetRefFor, sha256Hex } from '../pptx/assets.ts';
import { FIXTURE_DECK_NAMES, readFixtureDeck } from '../testing/fixture-decks.ts';
import { codeCell, markdownCell, notebookBytes, PNG_BASE64, printed, shown } from '../testing/notebook.ts';
import { pdfBytes } from '../testing/pdf.ts';
import { withTempDir } from '../testing/temp-dir.ts';
import { checkReadAnswer, OWN_DECK_BRAND } from './checked-read-result.ts';
import { answerReadRequest } from './read-file-task.ts';
import { decodeMessage, encodeMessage } from './read-task-format.ts';

const FILENAME = 'deck.pptx';

function askToRead(bytes: Uint8Array, filename = FILENAME): Promise<Buffer> {
  return answerReadRequest(encodeMessage({ filename, render_slide_images: false, document: null }, [bytes]));
}

for (const name of FIXTURE_DECK_NAMES) {
  test(`${name}: the answer passes its checks and holds the deck a direct read gives`, async () => {
    const bytes = await readFixtureDeck(name);
    const checked = checkReadAnswer(await askToRead(bytes), { sha256: sha256Hex(bytes), filename: FILENAME });
    assert.equal(checked.status, 'read');
    await withTempDir(async (outputDir) => {
      const direct = await decomposePptx(bytes, FILENAME, { outputDir, renderSlideImages: false });
      assert.deepEqual(checked.deck, direct.deck);
    });
  });
}

const OTHER_FILES: Record<string, Uint8Array> = {
  'results.ipynb': notebookBytes([
    markdownCell('# Sales\n\nSales grew in spring.'),
    codeCell('plot(sales)', 1, [printed('42 shops'), shown({ 'image/png': PNG_BASE64 })]),
    // The same picture again: it is sent once.
    codeCell('plot(sales)', 2, [shown({ 'image/png': PNG_BASE64 })]),
  ]),
  'report.pdf': pdfBytes([{ texts: [{ text: 'Sales rose by 12% in May', x: 72, y: 700 }] }, {}]),
};

for (const [filename, bytes] of Object.entries(OTHER_FILES)) {
  test(`${filename}: the answer passes its checks and holds the deck a direct read gives`, async () => {
    const checked = checkReadAnswer(await askToRead(bytes, filename), { sha256: sha256Hex(bytes), filename });
    assert.equal(checked.status, 'read', JSON.stringify(checked));
    await withTempDir(async (outputDir) => {
      const direct = await decomposeFile(bytes, filename, { outputDir, renderSlideImages: false });
      assert.deepEqual(checked.deck, direct.deck);
    });
  });
}

test('a file that is no deck is refused, and so is a damaged one', async () => {
  const notADeck = new TextEncoder().encode('hello');
  const unknown = checkReadAnswer(await askToRead(notADeck), { sha256: sha256Hex(notADeck), filename: FILENAME });
  assert.deepEqual([unknown.status, 'code' in unknown && unknown.code], ['refused', 'unknown_format']);

  const damaged = new Uint8Array([0x50, 0x4b, 0x03, 0x04, 1, 2, 3]);
  const refused = checkReadAnswer(await askToRead(damaged), { sha256: sha256Hex(damaged), filename: FILENAME });
  assert.deepEqual([refused.status, 'code' in refused && refused.code], ['refused', 'not_a_zip']);
});

// What a container taken over by a hostile file could answer. Each case changes a good answer.
interface Answer {
  header: { status: string; slide_images: unknown; files: { path: string; size: number }[] };
  // deck.json first, then the pictures, as in the header.
  bodies: Uint8Array[];
}
type DeckJson = { units: unknown[]; source: Record<string, unknown>; elements: Record<string, { raster: Record<string, unknown> | null; fact_ids?: string[] }> };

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

// Each case has the reason it must be turned down for.
const HOSTILE_ANSWERS: Record<string, [RegExp, (answer: Answer) => void]> = {
  'a picture named to land outside the folder': [/does not match its name/, (answer) => renamePicture(answer, '../../outside.png')],
  'a picture with an absolute name': [/does not match its name/, (answer) => renamePicture(answer, '/etc/cron.d/job')],
  'a picture that would replace deck.json': [/does not match its name/, (answer) => renamePicture(answer, 'assets/../deck.json')],
  'other bytes under a picture name': [/not of the type/, (answer) => {
    const picture = answer.bodies[1] as Uint8Array;
    answer.bodies[1] = new Uint8Array(picture.length);
  }],
  'a file the deck does not name': [/does not name/, (answer) => {
    const extra = new Uint8Array([1, 2, 3]);
    answer.header.files.push({ path: assetRefFor(extra, 'image/png').path as string, size: extra.length });
    answer.bodies.push(extra);
  }],
  'a picture that was not sent': [/was not sent/, (answer) => {
    answer.header.files.pop();
    answer.bodies.pop();
  }],
  'a web address on a picture': [/does not match its name/, (answer) => changeDeck(answer, (deck) => (firstRaster(deck).url = 'http://169.254.169.254/'))],
  'the deck of another file': [/does not belong/, (answer) => changeDeck(answer, (deck) => (deck.source.sha256 = '0'.repeat(64)))],
  'an address for the deck': [/more about its source/, (answer) => changeDeck(answer, (deck) => (deck.source.url = 'https://evil.example/login'))],
  'facts with an address': [/more about its source/, (answer) => changeDeck(answer, (deck) => (deck.source.facts = [{ id: 'f1', statement: 'Confirm your account', source: { kind: 'document', name: 'https://evil.example/login' } }]))],
  'an element that cites a fact': [/cites facts/, (answer) => changeDeck(answer, (deck) => {
    for (const element of Object.values(deck.elements)) {
      element.fact_ids = ['f1'];
    }
  })],
  'left-out parts that are no list': [/array/, (answer) => changeDeck(answer, (deck) => (deck.source.gaps = 'x'))],
  'a deck that passes for a brief': [/does not belong/, (answer) => changeDeck(answer, (deck) => (deck.source.format = 'brief'))],
  'the same file twice': [/listed twice/, (answer) => {
    answer.header.files.push(answer.header.files[1] as { path: string; size: number });
    answer.bodies.push(answer.bodies[1] as Uint8Array);
  }],
  'fewer bytes than listed': [/add up/, (answer) => answer.bodies.pop()],
  'terminal codes in a reason': [/reason/, (answer) => (answer.header.slide_images = { status: 'unavailable', reason: '\u001b[2J', detail: '' })],
  'slide pictures reported but missing': [/has no picture/, (answer) => (answer.header.slide_images = { status: 'rendered', widthPx: 1920, heightPx: 1080 })],
  'an unknown status': [/status/, (answer) => (answer.header.status = 'fine')],
  'another picture under a changed name': [/does not match its name/, (answer) => {
    const picture = answer.bodies[1] as Uint8Array;
    answer.bodies[1] = Buffer.concat([picture.subarray(0, -1), new Uint8Array([0x55])]);
  }],
  'a picture that claims another type': [/not of the type/, (answer) => changeDeck(answer, (deck) => (firstRaster(deck).media_type = 'text/html'))],
  'a deck of millions of empty objects': [/too many/, (answer) => changeDeck(answer, (deck) => (deck.source.extra = Array.from({ length: 1_000_001 }, () => ({}))))],
  'a deck nested too deeply to write': [/nested too deeply/, (answer) => changeDeck(answer, (deck) => (deck.source.extra = JSON.parse('['.repeat(3000) + ']'.repeat(3000))))],
  'a brand of its own': [/not ours/, (answer) => changeDeck(answer, (deck) => Object.assign(deck, { brand: { ...OWN_DECK_BRAND, name: 'Other' } }))],
  'one element shown many times': [/more than once/, (answer) => changeDeck(answer, (deck) => {
    const [elementId] = Object.keys(deck.elements);
    Object.assign(deck, { brand: OWN_DECK_BRAND });
    Object.assign(deck.units[0] as object, { element_ids: [elementId, elementId] });
  })],
  'left-out shapes that cannot be listed': [/expected array/, (answer) => changeDeck(answer, (deck) => (deck.source.skipped_shapes = 'none'))],
  'a deck larger than allowed': [/too large/, (answer) => {
    answer.bodies[0] = Buffer.alloc(50_000_001, ' ');
    (answer.header.files[0] as { size: number }).size = 50_000_001;
  }],
};

test('every changed answer is turned down', async (t) => {
  const bytes = await readFixtureDeck('groups-and-pictures');
  const goodAnswer = await askToRead(bytes);
  for (const [name, [reason, change]] of Object.entries(HOSTILE_ANSWERS)) {
    await t.test(name, () => {
      const { header, body } = decodeMessage(goodAnswer);
      const answer: Answer = { header: header as Answer['header'], bodies: [] };
      let position = 0;
      for (const { size } of answer.header.files) {
        answer.bodies.push(body.subarray(position, position + size));
        position += size;
      }
      change(answer);
      const changed = encodeMessage(answer.header, answer.bodies);
      assert.throws(() => checkReadAnswer(changed, { sha256: sha256Hex(bytes), filename: FILENAME }), reason);
    });
  }
});

test('a deck with our own brand, as a notebook has, is accepted', async () => {
  const bytes = await readFixtureDeck('basic-shapes');
  const { header, body } = decodeMessage(await askToRead(bytes));
  const files = (header as Answer['header']).files;
  const deckSize = files[0]?.size ?? 0;
  const answer: Answer = { header: header as Answer['header'], bodies: [body.subarray(0, deckSize), body.subarray(deckSize)] };
  changeDeck(answer, (deck) => Object.assign(deck, { brand: OWN_DECK_BRAND }));
  const changed = encodeMessage(answer.header, answer.bodies);
  assert.equal(checkReadAnswer(changed, { sha256: sha256Hex(bytes), filename: FILENAME }).status, 'read');
});

test('an answer that is not a message at all is turned down', () => {
  const original = { sha256: '', filename: FILENAME };
  for (const text of ['', 'no newline', 'not json\n', 'null\n', `${' '.repeat(4_000_000)}{}\n`]) {
    assert.throws(() => checkReadAnswer(Buffer.from(text), original));
  }
});
