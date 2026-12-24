// A deck made from a brief, planned by the free stand-in, can always be rendered with its
// captions drawn, whatever characters the brief's code and texts hold.
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { parseVideoPlan } from '../../../packages/contracts/src/video-plan.ts';
import { compileManifest } from '../../../packages/render/src/compile-manifest.ts';
import { loadCaptionFontMetrics } from '../../../packages/render/src/font-metrics.ts';
import { decomposePptx } from '../../media-executor/src/decompose-pptx.ts';
import { runDeckCommand } from './deck-command.ts';
import { runPlanCommand } from './plan-command.ts';

const SAMPLE_BRIEF = fileURLToPath(new URL('../../media-executor/src/deck-writer/samples/every-slide-kind.brief.json', import.meta.url));
const folder = await mkdtemp(join(tmpdir(), 'stand-in-render-test-'));
after(() => rm(folder, { recursive: true, force: true }));

test('a stand-in plan of the every-slide-kind sample compiles with burned-in captions', async () => {
  let errors = '';
  const io = { stdout: { write: () => true }, stderr: { write: (text: string) => (errors += text) } };
  const deckPath = join(folder, 'deck.pptx');
  assert.equal(await runDeckCommand([SAMPLE_BRIEF, '--out', deckPath], io), 0, errors);
  const { deck, slideImages } = await decomposePptx(new Uint8Array(await readFile(deckPath)), 'deck.pptx', { outputDir: folder });
  assert.ok(slideImages.status === 'rendered', JSON.stringify(slideImages));
  await writeFile(join(folder, 'deck.json'), JSON.stringify(deck));

  const size = { width: slideImages.widthPx, height: slideImages.heightPx };
  const pictureSizes = new Map(slideImages.images.map((image) => [image.path as string, size]));
  const metrics = await loadCaptionFontMetrics();
  const noNetwork = async () => {
    throw new Error('this test must not send any request');
  };

  // Without the fact record the language label is not cited, so the narration starts with the
  // code, which holds box-drawing characters that the caption font does not have.
  for (const hasRecord of [true, false]) {
    if (!hasRecord) {
      await rm(join(folder, 'deck-facts.json'));
    }
    assert.equal(await runPlanCommand(['plan', folder, '--stand-in'], io, { env: {}, fetch: noNetwork }), 0, errors);
    const plan = parseVideoPlan(JSON.parse(await readFile(join(folder, 'plan.json'), 'utf8')));
    const compiled = compileManifest({ deck, plan, pictureSizes, metrics, options: { burnedCaptions: true, watermarkText: null } });
    assert.ok(compiled.status === 'ready', `record: ${hasRecord}, ${JSON.stringify(compiled)}`);
    assert.equal(compiled.manifest.captions.burned_in, true);
  }
});
