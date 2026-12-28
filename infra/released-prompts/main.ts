// Fails when a line of the record of released prompts changed since this branch left `base`
// (origin/main unless another commit is given):
//   node infra/released-prompts/main.ts [base]
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { RECORD_PATH, recordProblem } from './compare-records.ts';

function git(...args: string[]): string {
  return execFileSync('git', args, { encoding: 'utf8' });
}

// Any git error, such as an unknown base, is thrown and ends the program with an error too.
function findProblem(base: string): string | null {
  const commonCommit = git('merge-base', base, 'HEAD').trim();
  const oldRecord = git('show', `${commonCommit}:${RECORD_PATH}`);
  const recordFile = path.join(git('rev-parse', '--show-toplevel').trim(), RECORD_PATH);
  if (!existsSync(recordFile)) {
    return `${RECORD_PATH} is gone. Put it back: it proves which words each released prompt had.`;
  }
  return recordProblem(oldRecord, readFileSync(recordFile, 'utf8'));
}

const problem = findProblem(process.argv[2] ?? 'origin/main');
if (problem === null) {
  console.log('No released prompt version was changed.');
} else {
  console.error(problem);
  process.exitCode = 1;
}
