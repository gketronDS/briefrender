import assert from 'node:assert/strict';
import { mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { contentSha256 } from './approval.ts';
import type { SourceCase } from './case-schema.ts';
import { runCasesCommand } from './cases-command.ts';
import { loadCase } from './load-case.ts';
import { SAMPLE_FILES, sampleSourceCase, writeCaseFolder } from './testing/sample-case.ts';

const scratch = await mkdtemp(join(tmpdir(), 'briefrender-source-cases-'));
after(() => rm(scratch, { recursive: true, force: true }));
const newParent = () => mkdtemp(join(scratch, 'case-'));

function approved(sourceCase: SourceCase): SourceCase {
  return { ...sourceCase, approval: { by: 'owner', on: '2026-01-02', content_sha256: contentSha256(sourceCase) } };
}

async function run(folders: string[]) {
  let stdout = '';
  let stderr = '';
  const io = { stdout: { write: (text: string) => (stdout += text) }, stderr: { write: (text: string) => (stderr += text) } };
  return { exitCode: await runCasesCommand(folders, io), stdout, stderr };
}

test('a case without approval is a draft, and the command says what it needs', async () => {
  const folder = await writeCaseFolder(await newParent(), sampleSourceCase());
  const { exitCode, stdout } = await run([folder]);
  assert.equal(exitCode, 0);
  assert.match(stdout, /BR-EVAL-901 version 1: draft/);
  assert.match(stdout, /3 of 3 quotes found/);
  assert.match(stdout, /still needs the owner's approval/);
  assert.ok(stdout.includes(contentSha256(sampleSourceCase())));
});

test('an approved case is runnable', async () => {
  const folder = await writeCaseFolder(await newParent(), approved(sampleSourceCase()));
  assert.equal((await loadCase(folder)).status, 'runnable');
});

const neededBy = async (folder: string) => {
  const report = await loadCase(folder);
  assert.equal(report.status, 'draft');
  return (report as { stillNeeded: string[] }).stillNeeded.join('\n');
};

const changesAfterApproval: Record<string, (sourceCase: SourceCase) => void> = {
  version: (item) => void (item.version = 2),
  title: (item) => void (item.title = 'Another title'),
  metadata: (item) => void (item.metadata.difficulty = 'easy'),
  input: (item) => void (item.input.entry_source_id = 'readme'),
  task: (item) => void (item.task.audience = 'Somebody else'),
  claims: (item) => void (item.claims.prohibited[0]!.severity = 'low'),
  creator_warnings: (item) => void (item.creator_warnings = []),
  decisions: (item) => void (item.decisions[0]!.answer = 'It must.'),
  provenance: (item) => void (item.provenance.may_be_published = false),
  description: (item) => void (item.description = 'Other words.'),
};

test('a change to any part after the approval makes it a draft again', async () => {
  const parts = Object.keys(sampleSourceCase()).filter((part) => !['schema_version', 'id', 'approval'].includes(part));
  assert.deepEqual(Object.keys(changesAfterApproval), parts, 'every part of a case is tried');
  for (const change of Object.values(changesAfterApproval)) {
    const changed = approved(sampleSourceCase());
    change(changed);
    assert.match(await neededBy(await writeCaseFolder(await newParent(), changed)), /what changed since the last one/);
  }
});

test('an approved case with a source that is not here is not runnable', async () => {
  const absent = sampleSourceCase();
  absent.input.sources[1] = { ...absent.input.sources[1]!, kind: 'git_file', repository: 'https://example.com/r', commit: 'a'.repeat(40) };
  const folder = await writeCaseFolder(await newParent(), approved(absent), { 'CHANGELOG.md': SAMPLE_FILES['CHANGELOG.md']! });
  assert.match(await neededBy(folder), /the file of the source "readme"/);
});

test('evidence that code cannot read needs a person, and then the case can run', async () => {
  const pdf = sampleSourceCase();
  const piece = pdf.claims.required[0]!.evidence[0]!;
  piece.locator = { type: 'pdf_page', page: 1 };
  assert.match(await neededBy(await writeCaseFolder(await newParent(), approved(pdf))), /a person to look up the evidence of "json_default"/);
  piece.seen_by_person = true;
  const folder = await writeCaseFolder(await newParent(), approved(pdf));
  assert.equal((await loadCase(folder)).status, 'runnable');
  assert.match((await run([folder])).stdout, /2 of 3 quotes found in the sources, 1 looked up by a person/);
});

test('a file that the case does not name is a problem', async () => {
  const folder = await writeCaseFolder(await newParent(), approved(sampleSourceCase()), { ...SAMPLE_FILES, 'docs/extra.md': 'More.' });
  const report = await loadCase(folder);
  assert.deepEqual(report, { status: 'invalid', problems: ['docs/extra.md is in the sources folder but not in the case'] });
});

test('an approved case with an open decision is not runnable', async () => {
  const open = sampleSourceCase();
  open.decisions[0]!.answer = null;
  const report = await loadCase(await writeCaseFolder(await newParent(), approved(open)));
  assert.equal(report.status, 'draft');
  assert.match((report as { stillNeeded: string[] }).stillNeeded.join(), /mention_node/);
});

test('a changed or missing source, a wrong quote and a wrong folder name are invalid', async () => {
  const changedFile = await writeCaseFolder(await newParent(), sampleSourceCase(), { ...SAMPLE_FILES, 'README.md': 'New words.' });
  const missingFile = await writeCaseFolder(await newParent(), sampleSourceCase(), { 'README.md': SAMPLE_FILES['README.md']! });
  const wrongQuote = sampleSourceCase();
  wrongQuote.claims.required[0]!.evidence[0]!.supporting_excerpt = 'Reports are written as XML.';
  const quoteFolder = await writeCaseFolder(await newParent(), wrongQuote);
  const otherName = await writeCaseFolder(await newParent(), sampleSourceCase(), SAMPLE_FILES, 'upgrade');
  const expected: [string, RegExp][] = [
    [changedFile, /fingerprint differs/],
    [missingFile, /CHANGELOG.md is missing/],
    [quoteFolder, /not at that place/],
    [otherName, /must be called BR-EVAL-901/],
  ];
  for (const [folder, reason] of expected) {
    const report = await loadCase(folder);
    assert.equal(report.status, 'invalid');
    assert.match((report as { problems: string[] }).problems.join('\n'), reason);
  }
});

test('a link that leads out of the sources folder is not followed', async () => {
  const outside = join(scratch, 'outside.md');
  await writeFile(outside, SAMPLE_FILES['CHANGELOG.md']!);
  const folder = await writeCaseFolder(await newParent(), sampleSourceCase(), { 'README.md': SAMPLE_FILES['README.md']! });
  await symlink(outside, join(folder, 'sources', 'CHANGELOG.md'));
  assert.equal((await loadCase(folder)).status, 'invalid');

  // Nor when the whole sources folder is a link.
  const elsewhere = await writeCaseFolder(await newParent(), sampleSourceCase());
  const linked = await writeCaseFolder(await newParent(), sampleSourceCase(), {});
  await symlink(join(elsewhere, 'sources'), join(linked, 'sources'));
  assert.equal((await loadCase(linked)).status, 'invalid');
});

test('one invalid case fails the command, and its text cannot control the terminal', async () => {
  const good = await writeCaseFolder(await newParent(), sampleSourceCase());
  const bad = sampleSourceCase();
  bad.input.entry_source_id = 'other';
  bad.claims.required[0]!.exact = [['no breaking changes \u001b[31m']];
  const { exitCode, stdout } = await run([good, await writeCaseFolder(await newParent(), bad)]);
  assert.equal(exitCode, 1);
  assert.match(stdout, /1 draft, 1 invalid/);
  assert.ok(!stdout.includes('\u001b'));
});

test('a file that is no JSON, or is not there, is one plain problem; no folder is bad usage', async () => {
  const folder = await writeCaseFolder(await newParent(), '{');
  assert.deepEqual(await loadCase(folder), { status: 'invalid', problems: ['case.json is not valid JSON'] });
  assert.deepEqual(await loadCase(join(scratch, 'nowhere')), { status: 'invalid', problems: ['case.json cannot be read'] });
  assert.equal((await run([])).exitCode, 2);
});
