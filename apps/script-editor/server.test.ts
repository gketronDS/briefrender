// The editor's server: who it answers, which files it gives, and saving and checking.
import assert from 'node:assert/strict';
import { cp, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { UNSAFE_TEXT, findUnsafeCharacter } from '../../packages/contracts/src/testing/unsafe-characters.ts';
import { runCli } from '../cli/src/cli.ts';
import { MARKER_PICTURE_16X9, writeMarkerJob } from '../media-executor/src/testing/marker-job.ts';
import { createJobFileList, requestedRange } from './job-file-list.ts';
import { MAX_REQUEST_BYTES } from './request-guard.ts';
import { startScriptServer } from './server.ts';
import { NO_NETWORK, openEditor, saveBody } from './testing/editor-client.ts';

const scratch = await mkdtemp(join(tmpdir(), 'briefrender-script-editor-'));
after(() => rm(scratch, { recursive: true, force: true }));
const silentIo = { stdout: { write: () => true }, stderr: { write: () => true } };

const markerJob = join(scratch, 'marker');
await writeMarkerJob(markerJob);
const briefJob = join(scratch, 'brief');
const SAMPLE_BRIEF = fileURLToPath(new URL('../media-executor/src/brief-deck/samples/week-of-pull-requests.brief.json', import.meta.url));
assert.equal(await runCli(['brief', SAMPLE_BRIEF, '--out', briefJob], silentIo), 0);
assert.equal(await runCli(['plan', briefJob, '--stand-in'], silentIo), 0);

let copyCount = 0;
async function copyOf(job: string): Promise<string> {
  copyCount += 1;
  const folder = join(scratch, `copy-${copyCount}`);
  await cp(job, folder, { recursive: true });
  return folder;
}

const readPlan = async (folder: string): Promise<any> => JSON.parse(await readFile(join(folder, 'plan.json'), 'utf8'));

// ── Who is answered ──────────────────────────────────────────────────────────

test('only the printed address is answered: another Host is refused', async (t) => {
  const editor = await openEditor(t, markerJob);
  assert.match(editor.server.address, /^http:\/\/127\.0\.0\.1:\d+\/$/);
  const { port } = new URL(editor.origin);
  for (const host of ['evil.example', `evil.example:${port}`, `localhost:${port}`, '127.0.0.1', `127.0.0.1:${port}.evil.example`]) {
    for (const path of ['/', '/api/script', '/page/main.ts']) {
      const answer = await editor.send('GET', path, { host });
      assert.equal(answer.status, 403, `${host} ${path}`);
      assert.ok(!answer.text.includes(editor.token));
    }
  }
});

test('a change without the token, the Origin or JSON is refused and changes nothing', async (t) => {
  const folder = await copyOf(markerJob);
  const before = await readFile(join(folder, 'plan.json'), 'utf8');
  const editor = await openEditor(t, folder);
  const body = JSON.stringify(saveBody(await editor.view(), { scn_01: 'Changed.' }));
  const good = { origin: editor.origin, 'x-script-token': editor.token, 'content-type': 'application/json' };
  const { origin: _origin, ...noOrigin } = good;
  const { 'x-script-token': _token, ...noToken } = good;
  const cases: [Record<string, string>, number][] = [
    [noOrigin, 403],
    [{ ...good, origin: 'null' }, 403],
    [{ ...good, origin: 'http://evil.example' }, 403],
    [noToken, 403],
    [{ ...good, 'x-script-token': '0'.repeat(64) }, 403],
    [{ ...good, 'x-script-token': 'é'.repeat(32) }, 403],
    [{ ...good, 'content-type': 'text/plain' }, 415],
    [{ ...good, 'content-type': 'application/x-www-form-urlencoded' }, 415],
  ];
  const audio: [Record<string, string>, number] = [{ ...good, 'content-type': 'audio/webm' }, 415];
  for (const path of ['/api/save', '/api/check', '/api/voice/preview', '/api/voice/send', '/api/voice/free', '/api/take/use', '/api/take/clear', '/api/presenter']) {
    for (const [headers, status] of [...cases, audio]) {
      assert.equal((await editor.send('POST', path, headers, body)).status, status, `${path} ${JSON.stringify(headers)}`);
    }
  }
  // The address for recordings refuses the same, and JSON too.
  for (const [headers, status] of cases) {
    const type = status === 415 ? headers['content-type'] : 'audio/webm';
    assert.equal((await editor.send('POST', '/api/take', { ...headers, 'content-type': type ?? '' }, body)).status, status, JSON.stringify(headers));
  }
  for (const type of ['application/json', 'audio/wav', 'audio/webmx', 'video/webmx', 'video/ogg', '']) {
    assert.equal((await editor.send('POST', '/api/take', { ...good, 'content-type': type }, body)).status, 415, type);
  }
  assert.equal((await editor.send('PUT', '/api/save', good, body)).status, 405);
  assert.equal(await readFile(join(folder, 'plan.json'), 'utf8'), before);
});

test('a request that is too large, not JSON or of another shape is refused', async (t) => {
  const editor = await openEditor(t, markerJob);
  const headers = { origin: editor.origin, 'x-script-token': editor.token, 'content-type': 'application/json' };
  assert.equal((await editor.send('POST', '/api/save', headers, 'x'.repeat(MAX_REQUEST_BYTES + 1))).status, 413);
  assert.equal((await editor.send('POST', '/api/save', headers, '{')).status, 400);
  const view = await editor.view();
  for (const body of [null, {}, { ...saveBody(view, { scn_01: 'x' }), folder: '/' }, saveBody(view, {})]) {
    assert.equal((await editor.change('/api/save', body)).status, 422, JSON.stringify(body));
  }
  const tooLong = await editor.change('/api/save', saveBody(view, { scn_01: 'x'.repeat(10_001) }));
  assert.match(tooLong.text, /are 10001 characters long; at most 10000 are allowed/);
});

test('every answer forbids inline scripts and anything from outside', async (t) => {
  const editor = await openEditor(t, markerJob);
  for (const path of ['/', '/page/main.ts', '/api/script', '/nothing']) {
    const { headers } = await editor.send('GET', path);
    const policy = String(headers['content-security-policy']);
    assert.ok(policy.startsWith("default-src 'none'; script-src 'self'; "));
    assert.ok(!policy.includes('unsafe') && !policy.includes('http') && !policy.includes('*'));
    assert.equal(headers['x-content-type-options'], 'nosniff');
    assert.equal(headers['cross-origin-resource-policy'], 'same-origin');
    // The microphone and the camera for this page itself, and no other device for anyone.
    const devices = String(headers['permissions-policy']).split(', ');
    assert.deepEqual(devices.filter((device) => !device.endsWith('=()')), ['microphone=(self)', 'camera=(self)']);
  }
  const html = (await editor.send('GET', '/')).text;
  assert.doesNotMatch(html, /<script(?![^>]*\ssrc="\/)|<style|\sstyle=|\son\w+=|(src|href)="(?!\/)/);
});

test('the page code is served without its types, and loads only files of its own', async (t) => {
  const editor = await openEditor(t, markerJob);
  const pending = ['/page/main.ts'];
  const seen = new Set<string>();
  while (pending.length > 0) {
    const path = pending.pop() as string;
    if (seen.has(path)) continue;
    seen.add(path);
    const answer = await editor.send('GET', path);
    assert.equal(answer.status, 200, path);
    assert.equal(answer.headers['content-type'], 'text/javascript; charset=utf-8');
    assert.doesNotMatch(answer.text, /import type|innerHTML|insertAdjacentHTML|\beval\(/);
    for (const [, imported] of answer.text.matchAll(/from '(\.{1,2}\/[^']+)'/g)) {
      pending.push(new URL(imported as string, `${editor.origin}${path}`).pathname);
    }
  }
  assert.equal(seen.size, 61);
});

test('every style file that the page names is served', async (t) => {
  const editor = await openEditor(t, markerJob);
  const html = (await editor.send('GET', '/')).text;
  const styles = [...html.matchAll(/<link rel="stylesheet" href="([^"]+)">/g)].map(([, address]) => address as string);
  assert.deepEqual(styles, ['/page/page.css', '/page/layout.css', '/page/download.css', '/page/player/player.css', '/page/recording/recording.css']);
  for (const address of styles) {
    const answer = await editor.send('GET', address);
    assert.equal(answer.status, 200, address);
    assert.equal(answer.headers['content-type'], 'text/css; charset=utf-8');
  }
});

// ── Files ────────────────────────────────────────────────────────────────────

test('a slide picture and a clip are served, a clip also in parts', async (t) => {
  const folder = await copyOf(markerJob);
  assert.equal(await runCli(['voice', folder, '--driver', 'silence'], silentIo), 0);
  const editor = await openEditor(t, folder);
  const [scene] = (await editor.view()).scenes;
  assert.ok(scene?.slide.kind === 'picture');
  const picture = await editor.send('GET', scene.slide.url);
  assert.equal(picture.headers['content-type'], 'image/png');
  assert.equal(picture.text, await readFile(join(folder, MARKER_PICTURE_16X9), 'latin1'));

  assert.equal(scene.audio.state, 'silent');
  const url = scene.audio.clip?.url ?? '';
  const whole = await editor.send('GET', url);
  assert.equal(whole.headers['content-type'], 'audio/wav');
  const part = await editor.send('GET', url, { range: 'bytes=4-11' });
  assert.deepEqual([part.status, part.headers['content-range'], part.text], [206, `bytes 4-11/${whole.text.length}`, whole.text.slice(4, 12)]);
  assert.equal((await editor.send('GET', url, { range: `bytes=${whole.text.length}-` })).status, 416);
});

test('a camera file gets an address only when it is an .mp4 inside the job folder', () => {
  const files = createJobFileList(markerJob, '');
  assert.match(files.addCameraVideo('voice/takes/scn_01/take-1.mp4', 'a') ?? '', /^\/files\/[0-9a-f]{64}$/);
  for (const path of ['../take-1.mp4', '/take-1.mp4', 'voice/../../take-1.mp4', 'take-1.webm', 'take-1.m4a', 'plan.json']) {
    assert.equal(files.addCameraVideo(path, 'a'), null, path);
  }
});

test('a range is read as HTTP defines it', () => {
  assert.deepEqual(requestedRange('bytes=0-', 10), { start: 0, end: 9 });
  assert.deepEqual(requestedRange('bytes=2-99', 10), { start: 2, end: 9 });
  assert.deepEqual(requestedRange('bytes=-3', 10), { start: 7, end: 9 });
  assert.deepEqual(requestedRange('bytes=-99', 10), { start: 0, end: 9 });
  assert.equal(requestedRange('bytes=10-', 10), 'unsatisfiable');
  assert.equal(requestedRange('bytes=-0', 10), 'unsatisfiable');
  for (const other of [undefined, 'bytes=-', 'bytes=0-1,3-4', 'lines=1-2', 'bytes=a-b']) {
    assert.equal(requestedRange(other, 10), null);
  }
});

test('no address leads to another file of the folder or outside it', async (t) => {
  const editor = await openEditor(t, markerJob);
  const paths = ['/plan.json', '/deck.json', '/files/plan.json', `/files/${'0'.repeat(64)}`, '/files/../plan.json', '/page/../server.ts', '/page/..%2fserver.ts', '/fonts/../README.md', '/fonts/README.md', '//etc/passwd', '/page/', '*'];
  for (const path of paths) {
    assert.equal((await editor.send('GET', path)).status, 404, path);
  }
});

test('a picture or a clip that leads outside the job folder is not served', async (t) => {
  const outside = join(scratch, 'outside.png');
  await cp(join(markerJob, MARKER_PICTURE_16X9), outside);
  const folder = await copyOf(markerJob);
  assert.equal(await runCli(['voice', folder, '--driver', 'silence'], silentIo), 0);
  const editor = await openEditor(t, folder);
  const before = (await editor.view()).scenes[0];
  assert.ok(before?.slide.kind === 'picture');

  // The address was given while the file was in the folder; it became a link afterwards.
  await rm(join(folder, MARKER_PICTURE_16X9));
  await symlink(outside, join(folder, MARKER_PICTURE_16X9));
  assert.equal((await editor.send('GET', before.slide.url)).status, 404);

  const voice = JSON.parse(await readFile(join(folder, 'voice.json'), 'utf8'));
  await writeFile(join(scratch, 'outside.wav'), 'secret');
  voice.scenes[0].file = '../outside.wav';
  await writeFile(join(folder, 'voice.json'), JSON.stringify(voice));
  const [scene] = (await editor.view()).scenes;
  assert.equal(scene?.slide.kind, 'none');
  assert.deepEqual([scene?.audio.state, scene?.audio.clip], ['unusable', null]);
});

// ── Saving and checking ──────────────────────────────────────────────────────

test('a save changes the words, times the scene again, and marks the audio', async (t) => {
  const folder = await copyOf(markerJob);
  assert.equal(await runCli(['voice', folder, '--driver', 'silence'], silentIo), 0);
  const editor = await openEditor(t, folder);
  const view = await editor.view();
  const saved = await editor.change('/api/save', saveBody(view, { scn_01: 'One two three four five six seven eight nine ten eleven twelve thirteen.', scn_03: 'Now with words.' }));
  assert.equal(saved.status, 200, saved.text);
  const reply = JSON.parse(Buffer.from(saved.text, 'latin1').toString('utf8'));
  assert.equal(reply.view.revision, 1);
  assert.deepEqual(reply.view.scenes.map((scene: any) => scene.audio.state), ['outdated', 'silent', 'none']);
  assert.deepEqual(reply.view.scenes[0].length, { seconds: 5, from: 'plan' });
  // The earlier audio can still be played.
  assert.equal((await editor.send('GET', reply.view.scenes[0].audio.clip.url)).status, 200);
  assert.deepEqual(reply.notes, ['Scene 1: the audio in voice.json speaks the earlier words; record it again or use “Remake voice” under “Narration”.']);
  const plan = await readPlan(folder);
  assert.deepEqual(plan.scenes.map((scene: any) => scene.narration.text).filter((_: string, index: number) => index !== 1), ['One two three four five six seven eight nine ten eleven twelve thirteen.', 'Now with words.']);
  // Unlike the marker job's own moves, these fill the new length.
  assert.equal(plan.scenes[0].focus_order.at(-1).start + plan.scenes[0].focus_order.at(-1).duration, 5);
});

test('a save for a plan that changed meanwhile is a conflict and changes nothing', async (t) => {
  const folder = await copyOf(markerJob);
  const editor = await openEditor(t, folder);
  const stale = saveBody(await editor.view(), { scn_01: 'Mine.' });
  // By hand, so the revision is the same and only the fingerprint tells.
  const plan = await readPlan(folder);
  plan.scenes[0].narration.text = 'Theirs.';
  await writeFile(join(folder, 'plan.json'), JSON.stringify(plan));
  for (const body of [stale, { ...stale, base_revision: 7 }]) {
    const refused = await editor.change('/api/save', body);
    assert.equal(refused.status, 409);
    assert.equal(JSON.parse(refused.text).reason, 'conflict');
  }
  assert.equal((await readPlan(folder)).scenes[0].narration.text, 'Theirs.');
});

test('a save is refused while another command holds the plan', async (t) => {
  const folder = await copyOf(markerJob);
  const editor = await openEditor(t, folder);
  const body = saveBody(await editor.view(), { scn_01: 'Mine.' });
  await writeFile(join(folder, 'plan.json.lock'), '1\n');
  const refused = await editor.change('/api/save', body);
  assert.equal(refused.status, 422);
  assert.match(refused.text, /Another command is changing plan\.json/);
});

test('a check is refused while another command holds the plan, and leaves it as it was', async (t) => {
  const folder = await copyOf(briefJob);
  const editor = await openEditor(t, folder);
  const { fingerprint } = await editor.view();
  const before = await readFile(join(folder, 'plan.json'), 'utf8');
  await writeFile(join(folder, 'plan.json.lock'), '1\n');
  const refused = await editor.change('/api/check', { base_fingerprint: fingerprint });
  assert.equal(refused.status, 422);
  assert.match(refused.text, /Another command is changing plan\.json/);
  assert.equal(await readFile(join(folder, 'plan.json'), 'utf8'), before);
});

test('a check of a plan that changed meanwhile is a conflict and writes nothing', async (t) => {
  const folder = await copyOf(briefJob);
  const editor = await openEditor(t, folder);
  const { fingerprint } = await editor.view();
  const plan = await readPlan(folder);
  plan.scenes[0].narration.text = 'Theirs.';
  await writeFile(join(folder, 'plan.json'), JSON.stringify(plan));
  const refused = await editor.change('/api/check', { base_fingerprint: fingerprint });
  assert.deepEqual([refused.status, JSON.parse(refused.text).reason], [409, 'conflict']);
  assert.equal((await readPlan(folder)).fact_check, null);
  assert.equal((await editor.change('/api/check', {})).status, 422);
});

test('of two saves at the same moment one is told to wait', async (t) => {
  const folder = await copyOf(markerJob);
  const editor = await openEditor(t, folder);
  const body = saveBody(await editor.view(), { scn_01: 'Mine.' });
  const answers = await Promise.all([editor.change('/api/save', body), editor.change('/api/save', body)]);
  assert.deepEqual(answers.map((answer) => answer.status).sort(), [200, 409]);
  assert.equal((await readPlan(folder)).revision, 1);
});

test('the check says what it did not compare, and a save clears it', async (t) => {
  const folder = await copyOf(briefJob);
  const editor = await openEditor(t, folder);
  assert.ok((await editor.view()).scenes.every((scene) => scene.check.result === 'not_checked'));
  const checked = JSON.parse((await editor.change('/api/check', { base_fingerprint: (await editor.view()).fingerprint })).text);
  assert.equal(checked.ok, true, JSON.stringify(checked));
  const plan = await readPlan(folder);
  assert.ok(plan.fact_check.summary.scenes_not_compared.length > 0);
  for (const scene of checked.view.scenes) {
    const isNotCompared = plan.fact_check.summary.scenes_not_compared.includes(scene.id);
    assert.equal(scene.check.result === 'not_compared', isNotCompared, scene.id);
    if (isNotCompared) {
      assert.equal(scene.check.headline, 'Not compared');
    }
    assert.doesNotMatch(JSON.stringify(scene.check), /verified|passed|correct/i);
  }
  assert.ok(checked.view.checkLines.some((line: string) => line.startsWith('Fact check: ')));

  const answer = await editor.change('/api/save', saveBody(checked.view, { [checked.view.scenes[0].id]: 'Sales tripled in the last week.' }));
  const saved = JSON.parse(Buffer.from(answer.text, 'latin1').toString('utf8'));
  assert.ok(saved.notes.includes('The fact check was cleared, because it describes the earlier plan; use “Check” again.'));
  assert.equal(saved.view.checkLines, null);
});

test("a brief's scene shows its drawing and the facts behind what it cites", async (t) => {
  const editor = await openEditor(t, briefJob);
  const { scenes } = await editor.view();
  assert.ok(scenes.every((scene) => scene.slide.kind === 'drawing'));
  const points = scenes.find((scene) => scene.sources.cited.some((source) => source.kind === 'point'));
  const fact = points?.sources.cited.flatMap((source) => source.facts).find((one) => one.statement.startsWith('Pull request 421'));
  assert.deepEqual(fact?.sourceLines.map((line) => `${line.label}: ${line.text}`), ['Pull request: #421, open', 'Title: Partial refunds', 'Commit: c40d77e2f918']);
  const slide = points?.slide;
  assert.ok(slide?.kind === 'drawing');
  const font = await editor.send('GET', slide.drawing.texts[0]?.fontUrl ?? '');
  assert.equal(font.headers['content-type'], 'font/ttf');
  // The lines of code on a slide are quoted as one line, without escapes.
  const code = scenes[3]?.sources.cited[0]?.evidence.at(-1) ?? '';
  assert.match(code, /^const receipt = await withRetry\( \(\) => /);
});

test('a scene that no edit can name is shown, but not offered for editing', async (t) => {
  const folder = await copyOf(briefJob);
  const plan = await readPlan(folder);
  plan.scenes[0].id = 'a/b';
  await writeFile(join(folder, 'plan.json'), JSON.stringify(plan));
  const editor = await openEditor(t, folder);
  const view = await editor.view();
  assert.deepEqual(view.scenes.slice(0, 2).map((scene) => scene.canEdit), [false, true]);
  const refused = await editor.change('/api/save', saveBody(view, { 'a/b': 'New.' }));
  assert.equal(refused.status, 422);
  assert.doesNotMatch(refused.text, /Op \d/);
});

test('hostile text from the files reaches the page only as escapes', async (t) => {
  const folder = await copyOf(briefJob);
  const deck = JSON.parse(await readFile(join(folder, 'deck.json'), 'utf8'));
  const plan = await readPlan(folder);
  const [scene] = plan.scenes;
  scene.id = UNSAFE_TEXT;
  scene.narration.evidence_refs = [UNSAFE_TEXT];
  deck.units.find((unit: any) => unit.id === scene.source_unit_id).element_ids.push(UNSAFE_TEXT);
  await writeFile(join(folder, 'deck.json'), JSON.stringify(deck));
  await writeFile(join(folder, 'plan.json'), JSON.stringify(plan));
  const editor = await openEditor(t, folder);
  const { id, narration, ...shown } = (await editor.view()).scenes[0] as any;
  assert.equal(shown.slide.kind, 'none');
  assert.equal(shown.sources.problems.length, 1);
  const texts = JSON.stringify(shown);
  assert.equal(findUnsafeCharacter(texts), null, texts);
});

// ── Starting and ending ──────────────────────────────────────────────────────

test('a folder the page cannot show is refused at the start', async () => {
  const options = { port: 0, voice: { elevenLabsApiKey: undefined, fetch: NO_NETWORK }, terminal: silentIo, hasSay: false };
  const missing = await startScriptServer({ ...options, folder: join(scratch, 'nowhere') });
  assert.match(JSON.stringify(missing), /Cannot open the job folder.*ENOENT/);
  const otherDeck = await copyOf(markerJob);
  const plan = await readPlan(otherDeck);
  await writeFile(join(otherDeck, 'plan.json'), JSON.stringify({ ...plan, deck_id: 'another' }));
  assert.match(JSON.stringify(await startScriptServer({ ...options, folder: otherDeck })), /made from deck/);
});

test('a port in use is named, and closing ends the server', async (t) => {
  const editor = await openEditor(t, markerJob);
  const port = Number(new URL(editor.origin).port);
  const second = await startScriptServer({ folder: markerJob, port, voice: { elevenLabsApiKey: undefined, fetch: NO_NETWORK }, terminal: silentIo, hasSay: false });
  assert.deepEqual(second, { status: 'failed', messages: [`Cannot use port ${port}: another program uses it; choose another with --port.`] });
  assert.equal(await editor.server.close('SIGINT'), 0);
  await assert.rejects(editor.send('GET', '/'), /ECONNREFUSED/);
});
