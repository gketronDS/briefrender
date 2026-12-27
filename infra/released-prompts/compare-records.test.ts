import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { RECORD_PATH, recordProblem } from './compare-records.ts';

const REPOSITORY = fileURLToPath(new URL('../../', import.meta.url));
const MAIN = fileURLToPath(new URL('./main.ts', import.meta.url));

// The real file, so a change of its layout that the check cannot read fails here.
const OLD_RECORD = readFileSync(path.join(REPOSITORY, RECORD_PATH), 'utf8');
const OLD_LINES = OLD_RECORD.split('\n').filter((line) => line.startsWith('  { id:'));
const FIRST_LINE = OLD_LINES[0] as string;
const LAST_LINE = OLD_LINES.at(-1) as string;
const NEW_LINE = `  { id: 'plan.outline', version: '9.0.0', sha256: '${'a'.repeat(64)}' },`;

function withLinesAtTheEnd(...lines: string[]): string {
  return OLD_RECORD.replace(`${LAST_LINE}\n`, `${[LAST_LINE, ...lines].join('\n')}\n`);
}

test('an unchanged record and new lines at the end are fine', () => {
  const newPrompt = NEW_LINE.replace('plan.outline', 'story.step-2').replace('9.0.0', '1.0.0-beta');
  assert.equal(recordProblem(OLD_RECORD, OLD_RECORD), null);
  assert.equal(recordProblem(OLD_RECORD, withLinesAtTheEnd(NEW_LINE)), null);
  assert.equal(recordProblem(OLD_RECORD, withLinesAtTheEnd(newPrompt, NEW_LINE)), null);
  assert.equal(recordProblem(OLD_RECORD, OLD_RECORD.replaceAll('\n', '\r\n')), null);
});

test('any other change is refused', () => {
  const firstHash = /[0-9a-f]{64}/.exec(FIRST_LINE)?.[0] ?? '';
  const changes: Record<string, string> = {
    'another hash': OLD_RECORD.replace(firstHash, 'a'.repeat(64)),
    'another version': OLD_RECORD.replace("version: '1'", "version: '2'"),
    'a removed line': OLD_RECORD.replace(`${FIRST_LINE}\n`, ''),
    'a removed last line': OLD_RECORD.replace(`${LAST_LINE}\n`, ''),
    'the last line replaced': OLD_RECORD.replace(LAST_LINE, NEW_LINE),
    'two lines in another order': OLD_RECORD.replace(`${FIRST_LINE}\n`, '').replace(LAST_LINE, `${LAST_LINE}\n${FIRST_LINE}`),
    'a new line in the middle': OLD_RECORD.replace(FIRST_LINE, `${FIRST_LINE}\n${NEW_LINE}`),
    'old lines in a comment': OLD_RECORD.replace(FIRST_LINE, `/* ${FIRST_LINE}`).replace(LAST_LINE, `${LAST_LINE} */`),
    'a new line that is code': withLinesAtTheEnd('  ...otherPrompts,'),
    'a released version again': withLinesAtTheEnd(LAST_LINE.replace(/[0-9a-f]{64}/, 'a'.repeat(64))),
    'a new version twice': withLinesAtTheEnd(NEW_LINE, NEW_LINE),
    'code after the list': `${OLD_RECORD}RELEASED_PROMPTS.length = 0;\n`,
    'an empty file': '',
  };
  for (const [name, newRecord] of Object.entries(changes)) {
    assert.notEqual(newRecord, OLD_RECORD, name);
    assert.notEqual(recordProblem(OLD_RECORD, newRecord), null, name);
  }
});

test('the problem names the line and shows both versions of it', () => {
  const changedLine = FIRST_LINE.replace("version: '1'", "version: '2'");
  const problem = recordProblem(OLD_RECORD, OLD_RECORD.replace(FIRST_LINE, changedLine)) ?? '';
  const lineNumber = OLD_RECORD.split('\n').indexOf(FIRST_LINE) + 1;
  assert.ok(problem.includes(`Line ${lineNumber} `), problem);
  assert.ok(problem.includes(FIRST_LINE.trim()) && problem.includes(changedLine.trim()), problem);
});

// Runs the command in a throwaway repository whose main has the old record.
function runCheck(newRecord: string | null, base = 'main', startFolder = '.'): { status: number | null; output: string } {
  const folder = mkdtempSync(path.join(tmpdir(), 'released-prompts-'));
  const git = (...args: string[]) =>
    execFileSync('git', ['-c', 'user.name=Test', '-c', 'user.email=test@example.com', '-c', 'commit.gpgsign=false', ...args], { cwd: folder });
  const recordFile = path.join(folder, RECORD_PATH);
  try {
    git('init', '--quiet', '--initial-branch=main');
    mkdirSync(path.dirname(recordFile), { recursive: true });
    writeFileSync(recordFile, OLD_RECORD);
    git('add', '.');
    git('commit', '--quiet', '--message=old');
    git('checkout', '--quiet', '-b', 'change');
    if (newRecord === null) {
      rmSync(recordFile);
    } else {
      writeFileSync(recordFile, newRecord);
    }
    const result = spawnSync(process.execPath, [MAIN, base], { cwd: path.join(folder, startFolder), encoding: 'utf8' });
    return { status: result.status, output: result.stdout + result.stderr };
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
}

test('the command passes for a new line and fails for a changed, removed or unreadable record', () => {
  assert.equal(runCheck(withLinesAtTheEnd(NEW_LINE)).status, 0);
  assert.equal(runCheck(withLinesAtTheEnd(NEW_LINE), 'main', 'apps/orchestrator').status, 0);

  const changed = runCheck(OLD_RECORD.replace(FIRST_LINE, NEW_LINE));
  assert.equal(changed.status, 1);
  assert.match(changed.output, /Line \d+ /);

  const removed = runCheck(null);
  assert.equal(removed.status, 1);
  assert.match(removed.output, /is gone/);

  // A base that cannot be read must never look like a pass.
  assert.equal(runCheck(OLD_RECORD, 'no-such-branch').status, 1);
});
