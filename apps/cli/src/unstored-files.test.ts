import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, beforeEach, test } from 'node:test';
import { originalState, unstoredFiles } from './unstored-files.ts';

const scratch = await mkdtemp(join(tmpdir(), 'briefrender-unstored-'));
after(() => rm(scratch, { recursive: true, force: true }));

let folder: string;
beforeEach(async () => {
  folder = await mkdtemp(join(scratch, 'job-'));
  await writeFile(join(folder, 'deck.json'), '{}');
  await writeFile(join(folder, 'project.json'), '{}');
});

test('a folder with only what is kept names nothing', async () => {
  await mkdir(join(folder, 'assets'));
  assert.deepEqual(await unstoredFiles(folder, null), []);
  assert.deepEqual(await unstoredFiles(folder, { fact_check: null }), []);
});

test('each thing that is there and not kept is named', async () => {
  const names = [
    'voice.json', 'takes.json', 'presenter.json', 'manifest.json', 'captions.vtt', 'captions.srt', 'video.mp4', 'render-report.json', 'plan-cost.json',
    'plan-cost-history.jsonl', 'voice-cost.json', 'voice-cost-history.jsonl', 'repository-evidence.json', 'repository-evidence.partial.json', 'deck.previous.json',
  ];
  await Promise.all(names.map((name) => writeFile(join(folder, name), 'x')));
  await mkdir(join(folder, 'voice'));
  await mkdir(join(folder, 'model-replies'));
  const found = await unstoredFiles(folder, { fact_check: { passed: true } });
  assert.deepEqual([...found].sort(), ['the fact check in plan.json', 'voice/', 'model-replies/', ...names].sort());
});

test('only a deck from PowerPoint can lack its original', () => {
  assert.equal(originalState({ source: { format: 'pptx' } }, false), 'not_kept');
  assert.equal(originalState({ source: { format: 'pptx' } }, true), 'kept');
  assert.equal(originalState({ source: { format: 'brief' } }, false), 'none');
});
