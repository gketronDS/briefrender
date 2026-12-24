import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { CliIo } from './cli.ts';
import { EDIT_USAGE_LINE, parseEditArguments, runEditCommand } from './edit-command.ts';

async function edit(argv: string[], options: Parameters<typeof runEditCommand>[2] = {}) {
  let stdout = '';
  let stderr = '';
  const io: CliIo = { stdout: { write: (text: string) => (stdout += text) }, stderr: { write: (text: string) => (stderr += text) } };
  const exitCode = await runEditCommand(argv, io, options);
  return { exitCode, stdout, stderr };
}

test('arguments: one folder and an ops file', () => {
  assert.deepEqual(parseEditArguments(['job', '--ops', 'a.json']), { folder: 'job', opsPath: 'a.json', reassemble: false });
  assert.deepEqual(parseEditArguments(['--reassemble', '--ops', 'a.json', 'job']), { folder: 'job', opsPath: 'a.json', reassemble: true });
  for (const argv of [[], ['job'], ['--ops', 'a.json'], ['job', 'b', '--ops', 'a.json'], [' ', '--ops', 'a.json'], ['job', '--ops', ''], ['job', '--ops', 'a.json', '--x']]) {
    assert.equal(parseEditArguments(argv), null, argv.join(' '));
  }
});

test('bad usage prints the usage line and exits with 2', async () => {
  assert.deepEqual(await edit([]), { exitCode: 2, stdout: '', stderr: `${EDIT_USAGE_LINE}\n` });
});
