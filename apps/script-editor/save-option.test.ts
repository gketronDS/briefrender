// An editor whose words are saved by someone else than plan.json.
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { writeMarkerJob } from '../media-executor/src/testing/marker-job.ts';
import { loadPageFiles } from './page-files.ts';
import { refusal } from './plan-actions.ts';
import { listenLocally, openFolderEditor } from './server.ts';
import type { SaveWords } from './server.ts';
import { connectEditor, NO_NETWORK, saveBody } from './testing/editor-client.ts';

const folder = await mkdtemp(join(tmpdir(), 'briefrender-save-option-'));
after(() => rm(folder, { recursive: true, force: true }));
await writeMarkerJob(folder);
const quiet = { stdout: { write: () => true }, stderr: { write: () => true } };

test('a save function gets the request as it is, and its reply reaches the page', async (t) => {
  const bodies: unknown[] = [];
  const replies: Awaited<ReturnType<SaveWords>>[] = [
    { notes: ['Kept.'], version: 7, saved_by: { name: 'someone' }, view: 'not this one' },
    refusal('conflict', ['Someone else saved first.']),
  ];
  const save: SaveWords = async (body) => {
    bodies.push(body);
    return replies.shift() ?? assert.fail('one save too many');
  };
  const opened = await openFolderEditor({ folder, prefix: '', voice: { elevenLabsApiKey: undefined, fetch: NO_NETWORK }, terminal: quiet, hasSay: false, save });
  assert.ok(opened.status === 'ready');
  const listening = await listenLocally({ port: 0, terminal: quiet, files: await loadPageFiles(), answer: opened.editor.answer });
  assert.ok(listening.status === 'listening');
  const { address, endAfter } = listening.listener;
  const server = { address, close: () => endAfter(opened.editor.close('SIGTERM')) };
  t.after(() => server.close());
  const editor = await connectEditor(server, '', () => '');
  const planBefore = await readFile(join(folder, 'plan.json'), 'utf8');

  const view = await editor.view();
  const body = saveBody(view, { scn_01: 'New words.' });
  const saved = await editor.change('/api/save', body);
  assert.equal(saved.status, 200);
  assert.deepEqual(JSON.parse(saved.text), { ok: true, view, notes: ['Kept.'], version: 7, saved_by: { name: 'someone' } });

  const refused = await editor.change('/api/save', { anything: true });
  assert.deepEqual([refused.status, JSON.parse(refused.text)], [409, { ok: false, reason: 'conflict', messages: ['Someone else saved first.'] }]);
  assert.deepEqual(bodies, [body, { anything: true }]);
  assert.equal(await readFile(join(folder, 'plan.json'), 'utf8'), planBefore);
});
