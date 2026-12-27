// Runs the collect command in-process against a fake GitHub. No test reaches the network or
// reads this machine's environment.
import assert from 'node:assert/strict';
import filePromises, { mkdir, mkdtemp, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises';
import { syncBuiltinESMExports } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { parseRepositoryEvidence } from '../../../packages/contracts/src/repository-evidence.ts';
import { createFakeGitHub } from '../../orchestrator/sources/github/testing/fake-github.ts';
import type { FakeReply } from '../../orchestrator/sources/github/testing/fake-github.ts';
import { CLOSED_UNMERGED, OPEN, pullRequestReply } from '../../orchestrator/sources/github/testing/sample-replies.ts';
import type { CliIo } from './cli.ts';
import { COLLECT_USAGE_LINE } from './collect-arguments.ts';
import { runCollectCommand } from './collect-command.ts';
import { readFactsInputs } from './facts-files.ts';
import { deckWithFacts } from './testing/facts-folder.ts';

const TOKEN = 'test-token-not-real';
const REPOSITORY = 'example-org/example-repo';
const scratch = await mkdtemp(join(tmpdir(), 'briefrender-collect-test-'));
after(() => rm(scratch, { recursive: true, force: true }));

const commit = (digit: string) => digit.repeat(40);
const checkRuns = (...conclusions: (string | null)[]) => ({
  json: {
    total_count: conclusions.length,
    check_runs: conclusions.map((conclusion, id) => ({ id, name: 'test', status: conclusion === null ? 'in_progress' : 'completed', conclusion })),
  },
});

// Six pull requests: merged with checks passed, failing, pending and absent; open; dropped.
const HOSTILE_TITLE = 'Fix \u202eeht\u001b[2J \u009b thing';
const PULL_REQUESTS = [
  pullRequestReply(1, { merge_commit_sha: commit('1'), title: HOSTILE_TITLE }),
  pullRequestReply(2, { merge_commit_sha: commit('2') }),
  pullRequestReply(3, { merge_commit_sha: commit('3') }),
  pullRequestReply(4, { merge_commit_sha: commit('4') }),
  pullRequestReply(5, OPEN),
  pullRequestReply(6, CLOSED_UNMERGED),
];
const CHECKS: Record<string, FakeReply> = { [commit('1')]: checkRuns('success'), [commit('2')]: checkRuns('success', 'failure'), [commit('3')]: checkRuns(null) };

function answer(path: string): FakeReply {
  if (path === '') return { json: { full_name: REPOSITORY, default_branch: 'main' } };
  if (path.startsWith('/pulls?')) return { json: path.endsWith('&page=1') ? PULL_REQUESTS : [] };
  if (path.includes('/status')) return { json: { state: 'pending', total_count: 0, statuses: [] } };
  if (path.startsWith('/releases?') || path.startsWith('/commits?')) return { json: [] };
  return CHECKS[path.split('/')[2] ?? ''] ?? checkRuns();
}

async function collect(argv: string[], env: Record<string, string> = {}, answerWith: (path: string) => FakeReply = answer) {
  const github = createFakeGitHub(answerWith);
  let stdout = '';
  let stderr = '';
  const io: CliIo = { stdout: { write: (text: string) => (stdout += text) }, stderr: { write: (text: string) => (stderr += text) } };
  const exitCode = await runCollectCommand(argv, io, { env, fetch: github.fetch, now: () => new Date('2026-04-01T08:00:00Z') });
  assert.ok(!`${stdout}${stderr}`.includes(TOKEN));
  return { exitCode, stdout, stderr, requests: github.requests };
}

test('writes the evidence and a summary of what was delivered in what state', async () => {
  const folder = join(scratch, 'new', 'folder');
  const run = await collect(['github', REPOSITORY, '--out', folder]);
  assert.equal(run.exitCode, 0, run.stderr);
  const path = join(folder, 'repository-evidence.json');
  // 1 for the repository, 2 pages, 4 for each merged pull request and 2 for each of the others,
  // then 1 for the releases and 1 for the commits since the first merge.
  assert.equal(
    run.stdout,
    'No token: reading the newest 8\n' +
      `Collected 6 pull requests from ${REPOSITORY}: 4 merged, 1 open, 1 closed without merging\n` +
      'Checks of the 4 merged ones that reached main: 1 passed, 0 passed only before merging, 1 failing, 1 pending, 1 with no checks\n' +
      'Releases: not known for 4 of the 4 merged pull requests\n' +
      'Made 25 requests to GitHub\n' +
      `Wrote ${path}\n`,
  );
  assert.equal(run.requests.length, 25);
  assert.deepEqual(await readdir(folder), ['repository-evidence.json']);

  const text = await readFile(path, 'utf8');
  const evidence = parseRepositoryEvidence(JSON.parse(text));
  assert.equal(evidence.collected_at, '2026-04-01T08:00:00.000Z');
  assert.equal(evidence.pull_requests[0]?.title, HOSTILE_TITLE);
  assert.match(text, /^[\n\x20-\x7e]+$/, 'the file shows control and bidirectional characters as escapes');
  assert.ok(!text.includes('long description'));
});

test('counts merges that did not reach the default branch apart, and names their branches safely', async () => {
  const into = (number: number, ref: string) => pullRequestReply(number, { base: { ref }, merge_commit_sha: commit(String(number)) });
  const pullRequests = [into(1, 'main'), into(2, 'part-1'), into(3, 'part-\u202e2'), into(4, 'part-1'), into(5, 'old')];
  const run = await collect(['github', REPOSITORY, '--out', join(scratch, 'stacked')], {}, (path) => {
    if (path.endsWith('&page=1')) return { json: pullRequests };
    if (path.startsWith('/compare/')) return path.includes(commit('5')) ? { status: 502 } : { json: { status: 'behind' } };
    return answer(path);
  });
  assert.match(run.stdout, /: 5 merged, 0 open, .*\nChecks of the 1 merged one that reached main: 1 passed, 0 passed only before merging, 0 failing, 0 pending, 0 with no checks\n/);
  assert.ok(run.stdout.includes('\nMerged elsewhere, merge commit not in main: 3, into "part-1", "part-\\u202e2"\n'), run.stdout);
  assert.ok(run.stdout.includes('\nMerged elsewhere, not known whether the merge commit is in main: 1, into "old"\n'), run.stdout);
});

test('names the changes that were reverted, and counts those in a release', async () => {
  const release = { tag_name: 'v2', name: null, draft: false, prerelease: false, published_at: '2026-03-20T10:00:00Z' };
  const undo = { sha: commit('9'), commit: { message: `Undo\n\nThis reverts commit ${commit('2')}.`, committer: { date: '2026-03-14T10:00:00Z' } }, parents: [] };
  const run = await collect(['github', REPOSITORY, '--out', join(scratch, 'after')], {}, (path) => {
    if (path.startsWith('/releases?')) return { json: [release] };
    if (path.startsWith('/commits?')) return { json: [undo, { ...undo, sha: commit('2'), commit: { ...undo.commit, message: 'Change (#2)' } }] };
    if (path.startsWith('/compare/')) return path.includes(commit('4')) ? { status: 502 } : { json: { status: path.includes(commit('3')) ? 'diverged' : 'ahead' } };
    return answer(path);
  });
  assert.match(run.stdout, /\nChecks of the 3 merged ones that reached main, not counting 1 reverted: 1 passed, .* 0 failing, 1 pending, 1 with no checks\n/);
  assert.ok(run.stdout.includes('\nReverted after merging: pull request 2\n'), run.stdout);
  assert.ok(run.stdout.includes('\nReleases: 1 of the 3 merged pull requests left after the reverted ones is in one, 1 not, 1 not known\n'), run.stdout);
});

test('says when it is not known whether a change was reverted', async () => {
  const run = await collect(['github', REPOSITORY, '--out', join(scratch, 'no-history')], {}, (path) => (path.startsWith('/commits?') ? { status: 502 } : answer(path)));
  assert.ok(run.stdout.includes('\nNot known whether reverted: pull requests 1, 2, 3, 4\n'), run.stdout);
});

test('a request limit reached after the last pull request does not fail the run', async () => {
  const folder = join(scratch, 'late-limit');
  let sentCount = 0;
  const run = await collect(['github', REPOSITORY, '--out', folder], {}, (path) => {
    sentCount += 1;
    return sentCount <= 23 ? answer(path) : { status: 403, headers: { 'x-ratelimit-remaining': '0' } };
  });
  assert.deepEqual([run.exitCode, run.stderr, await readdir(folder)], [0, '', ['repository-evidence.json']]);
  assert.ok(run.stdout.includes("\nGitHub's request limit was reached before all releases and reverts were read\n"), run.stdout);
});

test('goes on past a merge commit GitHub no longer has, and names the pull request', async () => {
  const folder = join(scratch, 'gone');
  const isGone = (path: string) => path.startsWith(`/commits/${commit('1')}/check-runs`);
  const run = await collect(['github', REPOSITORY, '--out', folder], {}, (path) => (isGone(path) ? { status: 422 } : answer(path)));
  assert.equal(run.exitCode, 0, run.stderr);
  assert.match(run.stdout, /reached main: 0 passed, .* 1 with no checks, 1 not known\n/);
  assert.ok(run.stdout.includes('\nChecks not known, because GitHub no longer has a commit of pull request 1\n'), run.stdout);
  const evidence = parseRepositoryEvidence(JSON.parse(await readFile(join(folder, 'repository-evidence.json'), 'utf8')));
  assert.deepEqual(evidence.pull_requests.map((each) => each.checks.merge_commit?.summary), ['unavailable', 'failed', 'pending', 'none', undefined, undefined]);
});

test('a run the request limit stops writes a part under another name and fails', async () => {
  const folder = join(scratch, 'part');
  await mkdir(folder);
  await writeFile(join(folder, 'repository-evidence.json'), 'earlier');
  let sentCount = 0;
  const run = await collect(['github', REPOSITORY, '--out', folder], { GITHUB_TOKEN: TOKEN }, (path) => {
    sentCount += 1;
    return sentCount <= 21 ? answer(path) : { status: 403, headers: { 'x-ratelimit-remaining': '0' } };
  });
  const partPath = join(folder, 'repository-evidence.partial.json');
  assert.equal(run.exitCode, 1);
  assert.match(run.stdout, /^Collected 4 pull requests .*\nThis is only a part: 2 more pull requests could not be read; the file names them under not_read\n/);
  assert.ok(run.stdout.endsWith(`Wrote ${partPath}\n`), run.stdout);
  assert.match(run.stderr, /^GitHub's hourly request allowance is used up\. [^\n]+\n$/);
  const evidence = parseRepositoryEvidence(JSON.parse(await readFile(partPath, 'utf8')));
  assert.deepEqual([evidence.complete, evidence.incomplete_reason, evidence.not_read], [false, 'request_limit', [5, 6]]);
  assert.equal(await readFile(join(folder, 'repository-evidence.json'), 'utf8'), 'earlier');
});

test('says so when only the newest were read: 30 with a token, and without one as many as always fit', async () => {
  const many = Array.from({ length: 31 }, (_, index) => pullRequestReply(index + 1));
  const run = await collect(['github', REPOSITORY, '--out', join(scratch, 'newest')], { GITHUB_TOKEN: TOKEN }, (path) => (path.startsWith('/pulls?') ? { json: many } : answer(path)));
  assert.match(run.stdout, /^Collected 30 pull requests .*\nThese are only the 30 most recently updated; the repository has more\n/);

  const withoutToken = async (...options: string[]) => {
    const argv = ['github', REPOSITORY, '--out', join(scratch, 'newest'), ...options];
    return (await collect(argv, {}, (path) => (path.startsWith('/pulls?') ? { json: many } : answer(path)))).stdout;
  };
  assert.match(await withoutToken(), /^No token: reading the newest 8\nCollected 8 pull requests /);
  assert.ok(!(await withoutToken('--since', '2026-04-01')).includes('No token'));
});

test('sends GITHUB_TOKEN, or else GH_TOKEN, and writes neither anywhere', async () => {
  const folder = join(scratch, 'token');
  const authorization = async (env: Record<string, string>) => (await collect(['github', REPOSITORY, '--out', folder], env)).requests[0]?.headers.get('authorization');
  assert.equal(await authorization({ GITHUB_TOKEN: TOKEN, GH_TOKEN: 'other-token-not-real' }), `Bearer ${TOKEN}`);
  assert.equal(await authorization({ GITHUB_TOKEN: '', GH_TOKEN: TOKEN }), `Bearer ${TOKEN}`);
  assert.equal(await authorization({}), null);
  assert.ok(!(await readFile(join(folder, 'repository-evidence.json'), 'utf8')).includes('not-real'));
});

test('refuses a token with a line break before sending anything, without showing it', async () => {
  const run = await collect(['github', REPOSITORY, '--out', join(scratch, 'none')], { GH_TOKEN: `${TOKEN}\n` });
  assert.equal(run.exitCode, 1);
  assert.match(run.stderr, /^GH_TOKEN holds a space, a line break .* Nothing was sent\.\n$/);
  assert.equal(run.requests.length, 0);
});

test('a refusal by GitHub is one line, exit code 1, and leaves an earlier file as it was', async () => {
  const folder = join(scratch, 'earlier');
  await mkdir(folder);
  await writeFile(join(folder, 'repository-evidence.json'), 'earlier');
  const run = await collect(['github', REPOSITORY, '--out', folder], { GITHUB_TOKEN: TOKEN }, () => ({ status: 401, json: { message: TOKEN } }));
  assert.deepEqual([run.exitCode, run.stdout], [1, '']);
  assert.equal(run.stderr, 'GitHub does not accept the token (HTTP 401); it may have expired or been revoked.\n');
  assert.equal(await readFile(join(folder, 'repository-evidence.json'), 'utf8'), 'earlier');
  const missing = join(scratch, 'not-made');
  await collect(['github', REPOSITORY, '--out', missing], {}, () => ({ status: 404 }));
  await assert.rejects(readdir(missing), { code: 'ENOENT' });
});

test('a write that fails halfway leaves the earlier file whole and no temporary file', async (t) => {
  const folder = join(scratch, 'disk-full');
  const path = join(folder, 'repository-evidence.json');
  await mkdir(folder);
  await writeFile(path, 'earlier');
  const realWriteFile = filePromises.writeFile;
  // Writes the first characters and then fails, as a full disk does. syncBuiltinESMExports
  // makes the command's own import of writeFile see the stand-in, and later the real one.
  t.mock.method(filePromises, 'writeFile', async (target: string, text: string) => {
    await realWriteFile(target, text.slice(0, 10));
    throw Object.assign(new Error('no space left'), { code: 'ENOSPC', path: target });
  });
  syncBuiltinESMExports();
  t.after(() => {
    t.mock.restoreAll();
    syncBuiltinESMExports();
  });

  const run = await collect(['github', REPOSITORY, '--out', folder]);
  assert.equal(run.exitCode, 1);
  assert.match(run.stderr, /^Cannot write output: [^\n]+ \(ENOSPC\)\n$/);
  assert.equal(await readFile(path, 'utf8'), 'earlier');
  assert.deepEqual(await readdir(folder), ['repository-evidence.json']);
});

test('bad arguments are one line and exit code 2, and send nothing', async () => {
  for (const argv of [[], ['github', 'no-slash', '--out', scratch], ['jira', 'a/b', '--out', scratch]]) {
    const run = await collect(argv);
    assert.deepEqual([run.exitCode, run.stdout, run.requests.length], [2, '', 0]);
    assert.match(run.stderr, /^[^\n]+\n$/);
  }
  assert.equal((await collect([])).stderr, `${COLLECT_USAGE_LINE}\n`);
});

test('replies that are each within their limits but too much together are refused in one line', async () => {
  // 100 checks with names of 1,000 control characters: 0.6 MB, far below the limit of one reply.
  const heavyRuns = Array.from({ length: 100 }, (_, id) => ({ id, name: '\u0001'.repeat(1_000), status: 'completed', conclusion: 'success' }));
  const heavy = { body: JSON.stringify({ total_count: 100, check_runs: heavyRuns }) };
  const many = Array.from({ length: 30 }, (_, index) => pullRequestReply(index + 1));
  const folder = join(scratch, 'heavy');
  const run = await collect(['github', REPOSITORY, '--out', folder], { GITHUB_TOKEN: TOKEN }, (path) => {
    if (path.endsWith('&page=1')) return { json: many };
    return path.includes('/check-runs') ? heavy : answer(path);
  });
  assert.equal(run.exitCode, 1);
  assert.match(run.stderr, /^The pull requests hold more than [^\n]+\n$/);
  await assert.rejects(readdir(folder), { code: 'ENOENT' });
});

test('a folder that cannot be written is one line, before any request is sent', async () => {
  const file = join(scratch, 'a-file');
  await writeFile(file, '');
  const occupied = join(scratch, 'occupied');
  await mkdir(join(occupied, 'repository-evidence.json'), { recursive: true });
  for (const [folder, code] of [[file, 'ENOTDIR'], [join(file, 'below', 'it'), 'ENOTDIR'], [occupied, 'EISDIR']] as const) {
    const run = await collect(['github', REPOSITORY, '--out', folder]);
    assert.deepEqual([run.exitCode, run.stdout, run.requests.length], [1, '', 0], folder);
    assert.match(run.stderr, new RegExp(`^Cannot write output: [^\\n]+ \\(${code}\\)\\n$`));
  }
});

// A character that shows nothing is one character of text and six bytes in the file, where it
// is written as an escape. A pull request here is about 0.2 million characters and 1.2 MB.
const UNSEEN_NAME = '\u200b'.repeat(1_000);
const UNSEEN_RUNS = { json: checkRuns(...Array.from({ length: 100 }, () => 'success')).json };
UNSEEN_RUNS.json.check_runs.forEach((run) => (run.name = UNSEEN_NAME));

function collectUnseen(folder: string, count: number) {
  const pullRequests = Array.from({ length: count }, (_, index) => pullRequestReply(index + 1));
  return collect(['github', REPOSITORY, '--out', folder], { GITHUB_TOKEN: TOKEN }, (path) => {
    if (path.startsWith('/pulls?')) return { json: path.endsWith('&page=1') ? pullRequests : [] };
    return path.includes('/check-runs') ? UNSEEN_RUNS : answer(path);
  });
}

test('the limit of 20 MB is on the bytes of the file: just under is written, over is refused', async () => {
  const folder = join(scratch, 'bytes');
  const path = join(folder, 'repository-evidence.json');
  const under = await collectUnseen(folder, 16);
  assert.equal(under.exitCode, 0, under.stderr);
  const { size } = await stat(path);
  assert.ok(size > 19_000_000 && size <= 20_000_000, `${size} bytes`);
  // What `collect` writes, `facts` reads.
  assert.equal('evidence' in (await readInputsBeside(folder)), true);

  await writeFile(path, 'earlier');
  const over = await collectUnseen(folder, 17);
  assert.deepEqual([over.exitCode, over.stdout], [1, '']);
  assert.match(over.stderr, /^The pull requests hold more than [^\n]+ 20 MB of text in all, [^\n]+\n$/);
  assert.equal(await readFile(path, 'utf8'), 'earlier');
  assert.deepEqual(await readdir(folder), ['deck.json', 'repository-evidence.json']);
});

async function readInputsBeside(folder: string) {
  await writeFile(join(folder, 'deck.json'), JSON.stringify(deckWithFacts([])));
  return readFactsInputs(folder);
}
