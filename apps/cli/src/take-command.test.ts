import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import type { TestContext } from 'node:test';
import { readSourceMaterial } from '../../../packages/contracts/src/source-material.ts';
import { encodeMessage } from '../../media-executor/src/isolation/read-task-format.ts';
import { makeDocx, paragraph } from '../../media-executor/src/testing/docx.ts';
import { writeDockerWithoutContainer, writeStandInDocker } from '../../media-executor/src/testing/stand-in-docker.ts';
import { GitHubError } from '../../orchestrator/sources/github/github-errors.ts';
import { IntakeError } from '../../orchestrator/sources/intake/intake-error.ts';
import type { SafeFetch } from '../../orchestrator/sources/intake/safe-fetch.ts';
import { takeIn } from './take-in.ts';
import { runTakeCommand } from './take-command.ts';
import type { TakeEnvironment } from './take-command.ts';

async function temporaryFolder(t: TestContext): Promise<string> {
  const folder = await mkdtemp(join(tmpdir(), 'briefrender-take-'));
  t.after(() => rm(folder, { recursive: true, force: true }));
  return folder;
}

const noFetch: typeof fetch = async () => assert.fail('something was fetched');
const noSafeFetch: SafeFetch = async () => assert.fail('something was fetched');

// A site that gives the same reply to every link.
function site(body: string, contentType: string): SafeFetch {
  return async (url) => ({ url: url.href, bytes: new TextEncoder().encode(body), contentType });
}

async function run(argv: string[], environment: Partial<TakeEnvironment> = {}) {
  let stdout = '';
  let stderr = '';
  const io = { stdout: { write: (text: string) => (stdout += text) }, stderr: { write: (text: string) => (stderr += text) } };
  const code = await runTakeCommand(argv, io, { fetch: noFetch, safeFetch: noSafeFetch, ...environment });
  return { code, stdout, stderr };
}

const NOTEBOOK = JSON.stringify({ nbformat: 4, nbformat_minor: 5, metadata: {}, cells: [{ cell_type: 'markdown', metadata: {}, source: ['# Churn\n', '\n', 'Customers left.'] }] });

test('a web page becomes source.json with its address', async (t) => {
  const folder = join(await temporaryFolder(t), 'new');
  const page = site('<title>Plans</title><h1>Plans</h1><p>Two plans.</p><img src="a.png">', 'text/html');
  const { code, stdout } = await run(['https://example.com/plans', '--out', folder], { safeFetch: page, now: () => new Date('2026-01-02T03:04:05Z') });
  assert.equal(code, 0);
  assert.equal(stdout, `Opening the link\nReading the page\nPlans: 1 passages\nNot read:\n  the whole document: one picture or video was left out, because only text is read\nWrote ${join(folder, 'source.json')}\n`);
  const reading = readSourceMaterial(new Uint8Array(await readFile(join(folder, 'source.json'))));
  assert.ok(reading.status === 'valid');
  assert.equal(reading.material.origin.url, 'https://example.com/plans');
  assert.equal(reading.material.origin.read_at, '2026-01-02T03:04:05.000Z');
});

test('a linked notebook becomes deck.json and keeps the address for people', async (t) => {
  const folder = join(await temporaryFolder(t), 'new');
  const { code } = await run(['github.com/a/b/blob/main/churn.ipynb', '--out', folder], { safeFetch: site(NOTEBOOK, 'text/plain') });
  assert.equal(code, 0);
  assert.deepEqual(await readdir(folder), ['deck.json']);
  const deck = JSON.parse(await readFile(join(folder, 'deck.json'), 'utf8')) as { source: Record<string, unknown> };
  assert.equal(deck.source.url, 'https://github.com/a/b/blob/main/churn.ipynb');
  assert.equal(deck.source.filename, 'churn.ipynb');
});

test('a Word file from this computer', async (t) => {
  const folder = await temporaryFolder(t);
  await writeFile(join(folder, 'plan.docx'), makeDocx(paragraph('We start in May.')));
  const { code, stdout } = await run([join(folder, 'plan.docx'), '--out', join(folder, 'new')]);
  assert.equal(code, 0);
  assert.match(stdout, /^Reading the document\nplan\.docx: 1 passages\n/);
});

test('--whole-folder reads a folder with a notebook in it as a part of its repository', async (t) => {
  const asked: unknown[] = [];
  const readRepository = async (name: unknown): Promise<never> => {
    asked.push(name);
    throw new GitHubError('repository_not_found', 'Not here.');
  };
  await run(['https://github.com/a/b/tree/main/app', '--whole-folder', '--out', join(await temporaryFolder(t), 'new')], { readRepository });
  assert.deepEqual(asked, [{ owner: 'a', name: 'b', ref: 'main', path: 'app' }]);
});

test('a folder of notebooks is a list to choose from, and nothing is written', async (t) => {
  const folder = join(await temporaryFolder(t), 'new');
  const github: typeof fetch = async () => Response.json([{ name: 'one.ipynb', type: 'file' }, { name: 'two.ipynb', type: 'file' }]);
  const { code, stdout } = await run(['https://github.com/a/b/tree/main/notebooks', '--out', folder], { fetch: github });
  assert.equal(code, 0);
  assert.match(stdout, /That folder holds 2 notebooks\. Run again with the link of one, or with --whole-folder to read the folder as a project:\n {2}https:\/\/github\.com\/a\/b\/blob\/main\/notebooks\/one\.ipynb\n/);
  await assert.rejects(readdir(folder));
});

test('never advises a token, and says when GitHub takes no more requests', async (t) => {
  const folder = join(await temporaryFolder(t), 'new');
  const link = 'https://github.com/a/b/tree/main/notebooks';
  const refusing = (status: number, headers: Record<string, string>): typeof fetch => async () => new Response('{"message":"x"}', { status, headers });
  const cases: [typeof fetch, RegExp][] = [
    [refusing(404, {}), /not exist/],
    [refusing(403, {}), /does not show that to everyone/],
    [refusing(500, {}), /did not answer just now/],
    [refusing(302, { location: 'https://a.com/' }), /cannot be used|renamed or moved/],
    [refusing(403, { 'x-ratelimit-limit': '60', 'x-ratelimit-remaining': '0', 'x-ratelimit-reset': '1900000000' }), /used up/],
  ];
  for (const [fetch, words] of cases) {
    const { code, stderr } = await run([link, '--out', folder], { fetch });
    assert.equal(code, 1);
    assert.match(stderr, words);
    assert.doesNotMatch(stderr, /token/i);
  }
});

test('a repository goes to its reader without a token, and one that explains nothing is refused plainly', async (t) => {
  const folder = join(await temporaryFolder(t), 'new');
  const nothing: TakeEnvironment['readRepository'] = async () => {
    throw new GitHubError('nothing_explains', 'x');
  };
  assert.match((await run(['https://github.com/a/b', '--out', folder], { readRepository: nothing })).stderr, /Nothing in that repository says what it is/);

  const asked: unknown[] = [];
  const readRepository: TakeEnvironment['readRepository'] = async (repository, options) => {
    asked.push(repository, options.token);
    throw new IntakeError('not_found', 'No.');
  };
  await run(['https://github.com/a/b', '--out', folder], { readRepository });
  assert.deepEqual(asked, [{ owner: 'a', name: 'b' }, null]);
});

test('a user who goes away stops the reading of a repository', async (t) => {
  const folder = join(await temporaryFolder(t), 'new');
  const user = new AbortController();
  const github: typeof fetch = async (_address, init) => {
    user.abort();
    assert.ok(init?.signal?.aborted);
    throw init.signal.reason;
  };
  const result = await takeIn({ link: 'https://github.com/a/b' }, { outputDir: folder, fetch: github, signal: user.signal });
  assert.ok(result.status === 'refused');
  assert.equal(result.code, 'stopped');
  await assert.rejects(readdir(folder));
});

test('files that cannot be read are refused with what to do, and leave nothing behind', async (t) => {
  const folder = await temporaryFolder(t);
  const cases: [string, string | Uint8Array, RegExp][] = [
    ['a.xlsx', 'PK', /Spreadsheets cannot be read yet/],
    ['a.csv', 'a,b\n1,2', /Spreadsheets/],
    ['a.doc', new Uint8Array([0xd0, 0xcf, 0, 0]), /Word file \(\.docx\)/],
    ['a.png', new Uint8Array([0x89, 0, 1]), /picture/],
    ['a.exe', new Uint8Array([0x4d, 0x5a, 0]), /You can use PowerPoint, PDF, Word, .* or saved web page files/],
    ['a.md', '', /nothing in that file/],
    ['a.docx', makeDocx('</w:body>'), /^That Word file is damaged/],
    ['a.docx', new Uint8Array([0xd0, 0xcf, 0x11, 0xe0, 0]), /protected with a password/],
    ['a.pptx', new Uint8Array([0xd0, 0xcf, 0x11, 0xe0, 0]), /protected with a password/],
    ['a.docx', new Uint8Array([0x50, 0x4b, 3, 4, 0]), /damaged, or is no Word file/],
    ['a.pptx', new Uint8Array([0x50, 0x4b, 3, 4, 0]), /^That deck is damaged/],
    ['a.pdf', new Uint8Array([0, 1]), /damaged, or is no PDF file/],
    ['a.txt', 'x'.repeat(10_000_001), /more than 10 MB of text/],
    ['a.ipynb', '{"nbformat": 4}', /cannot be read/],
    ['a.html', '<div id="root"></div><script>x</script>', /No text was found on that page/],
  ];
  for (const [filename, content, words] of cases) {
    const bytes = typeof content === 'string' ? new TextEncoder().encode(content) : content;
    const result = await takeIn({ filename, bytes }, { outputDir: join(folder, 'new'), fetch: noFetch, safeFetch: noSafeFetch });
    assert.ok(result.status === 'refused', filename);
    assert.match(result.message, words, filename);
    await assert.rejects(readdir(join(folder, 'new')), filename);
  }
});

test('wrong words, a missing file and a folder in use', async (t) => {
  const folder = await temporaryFolder(t);
  assert.equal((await run(['https://a.com'])).code, 2);
  assert.equal((await run(['a', 'b', '--out', folder])).code, 2);
  assert.match((await run(['missing.pdf', '--out', folder])).stderr, /Cannot use missing\.pdf \(ENOENT\)/);
  await writeFile(join(folder, 'deck.json'), '{}');
  assert.match((await run(['https://a.com', '--out', folder])).stderr, /already holds files/);
});

// ── --isolated ───────────────────────────────────────────────────────────────

const now = () => new Date('2026-01-02T03:04:05Z');
const PAGE = '<title>Plans</title><h1 id="top">Plans</h1><p>Two plans.</p><h2 id="b">Big</h2><p>Costs 5.</p>';
const SOURCES: Record<string, { given: string; safeFetch: SafeFetch }> = {
  'a web page': { given: 'https://example.com/plans', safeFetch: site(PAGE, 'text/html') },
  'a page without a safe address': { given: 'http://example.com/plans', safeFetch: site(PAGE, 'text/html') },
  'a notebook': { given: 'https://github.com/a/b/blob/main/churn.ipynb', safeFetch: site(NOTEBOOK, 'text/plain') },
  'an empty page': { given: 'https://example.com/', safeFetch: site('<title>Plans</title>', 'text/html') },
  'a damaged notebook': { given: 'https://example.com/a.ipynb', safeFetch: site('{"cells": 1}', 'text/plain') },
  'a file of another kind': { given: 'https://example.com/a.csv', safeFetch: site('a,b', 'text/csv') },
};

for (const [name, { given, safeFetch }] of Object.entries(SOURCES)) {
  test(`${name}: the container gives what a direct reading gives`, async (t) => {
    const folder = await temporaryFolder(t);
    const [direct, isolated] = [join(folder, 'direct'), join(folder, 'isolated')];
    const expected = await run([given, '--out', direct], { safeFetch, now });
    const actual = await run([given, '--out', isolated, '--isolated'], { safeFetch, now, isolation: { docker: await writeDockerWithoutContainer(folder) } });
    assert.deepEqual([actual.code, actual.stderr], [expected.code, expected.stderr]);
    if (expected.code === 0) {
      const [file] = await readdir(direct);
      assert.deepEqual(await readdir(isolated), [file]);
      assert.equal(await readFile(join(isolated, file as string), 'utf8'), await readFile(join(direct, file as string), 'utf8'));
    }
  });
}

test('with --isolated and no Docker nothing is opened, and the person is told', async (t) => {
  const folder = await temporaryFolder(t);
  const { code, stderr } = await run(['https://example.com/', '--out', join(folder, 'new'), '--isolated'], { safeFetch: site(PAGE, 'text/html'), isolation: { docker: join(folder, 'no-docker') } });
  assert.equal(code, 1);
  assert.match(stderr, /^Docker was not found/);
  assert.deepEqual(await readdir(folder), []);
});

test('a document that the container made up is not kept', async (t) => {
  const folder = await temporaryFolder(t);
  await run(['https://example.com/plans', '--out', join(folder, 'good')], { safeFetch: site(PAGE, 'text/html'), now });
  const good = await readFile(join(folder, 'good', 'source.json'), 'utf8');
  const changes: Record<string, (text: string) => string> = {
    nothing: (text) => text,
    'a passage that opens another site': (text) => text.replace('"https://example.com/plans#b"', '"https://evil.example/#b"'),
    'a passage that opens a site with a longer name': (text) => text.replace('"https://example.com/plans#b"', '"https://example.com/plans.evil"'),
    'another address': (text) => text.replaceAll('https://example.com/plans', 'https://evil.example/plans'),
    'another file': (text) => text.replace(/"sha256": "../, '"sha256": "00'),
    'another time': (text) => text.replace('2026-01-02', '2020-01-02'),
    'another kind of source': (text) => text.replace('"kind": "web_page"', '"kind": "repository"'),
    'the name of another document': (text) => text.replace('"name": "Plans"', '"name": "The law"'),
    'a licence': (text) => text.replace('"kind": "web_page"', '"kind": "web_page", "licence": "MIT"'),
  };
  for (const [name, change] of Object.entries(changes)) {
    const changed = change(good);
    assert.equal(changed === good, name === 'nothing', name);
    await writeFile(join(folder, 'answer'), encodeMessage({ status: 'document' }, [Buffer.from(changed)]));
    const docker = await writeStandInDocker(folder, `cat > /dev/null; cat '${folder}/answer'`);
    const { code, stderr } = await run(['https://example.com/plans', '--out', join(folder, 'new'), '--isolated'], { safeFetch: site(PAGE, 'text/html'), now, isolation: { docker } });
    assert.equal(code, name === 'nothing' ? 0 : 1, name);
    if (name !== 'nothing') {
      assert.match(stderr, /could not be read safely/, name);
    }
    await rm(join(folder, 'new'), { recursive: true, force: true });
  }
});

test('Ctrl-C stops the container, and nothing is written', async (t) => {
  const folder = await temporaryFolder(t);
  const calls = join(folder, 'calls');
  const docker = await writeStandInDocker(folder, `echo started > '${calls}'; exec sleep 30`);
  // Interrupts as soon as the container runs.
  const onInterrupt = (listener: (signal: 'SIGINT') => void) => {
    const timer = setInterval(() => existsSync(calls) && listener('SIGINT'), 20);
    return () => clearInterval(timer);
  };
  const startedAt = Date.now();
  const { code, stderr } = await run(['https://example.com/', '--out', join(folder, 'new'), '--isolated'], { safeFetch: site(PAGE, 'text/html'), isolation: { docker }, onInterrupt });
  assert.deepEqual([code, stderr], [130, 'Interrupted by SIGINT. Nothing was written.\n']);
  assert.ok(Date.now() - startedAt < 15_000);
  assert.equal((await readdir(folder)).includes('new'), false);
});

test('while the given file is still being read, Ctrl-C ends the program as ever', async (t) => {
  const folder = await temporaryFolder(t);
  const docker = await writeStandInDocker(folder, 'exit 0');
  let isListening = false;
  const onInterrupt = () => {
    isListening = true;
    return () => {};
  };
  const { code } = await run([join(folder, 'missing.pdf'), '--out', join(folder, 'new'), '--isolated'], { isolation: { docker }, onInterrupt });
  assert.deepEqual([code, isListening], [1, false]);
});

test('after Ctrl-C it does not say that nothing was written when something was', async (t) => {
  const folder = await temporaryFolder(t);
  const output = join(folder, 'new');
  // Stands for a disk that got full after the first file.
  const docker = await writeStandInDocker(folder, `mkdir '${output}'; echo > '${output}/part'; exec sleep 30`);
  const onInterrupt = (listener: (signal: 'SIGINT') => void) => {
    const timer = setInterval(() => existsSync(join(output, 'part')) && listener('SIGINT'), 20);
    return () => clearInterval(timer);
  };
  const { code, stderr } = await run(['https://example.com/', '--out', output, '--isolated'], { safeFetch: site(PAGE, 'text/html'), isolation: { docker }, onInterrupt });
  assert.deepEqual([code, stderr], [130, `Interrupted by SIGINT. ${output} is not empty: what this command left there is not complete.\n`]);
});
