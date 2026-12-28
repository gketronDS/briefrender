import assert from 'node:assert/strict';
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import type { TestContext } from 'node:test';
import { readSourceMaterial } from '../../../packages/contracts/src/source-material.ts';
import { makeDocx, paragraph } from '../../media-executor/src/testing/docx.ts';
import { GitHubError } from '../../orchestrator/sources/github/github-errors.ts';
import { IntakeError } from '../../orchestrator/sources/intake/intake-error.ts';
import type { SafeFetch } from '../../orchestrator/sources/intake/safe-fetch.ts';
import { runTakeCommand } from './take-command.ts';
import type { TakeEnvironment } from './take-command.ts';
import { takeIn } from './take-in.ts';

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
