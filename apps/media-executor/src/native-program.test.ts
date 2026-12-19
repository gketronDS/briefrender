import assert from 'node:assert/strict';
import { test } from 'node:test';
import { runNativeProgram } from './native-program.ts';

const NODE = process.execPath;

test('a finished program gives its stdout', async () => {
  const run = await runNativeProgram(NODE, ['-e', "process.stdout.write('hi')"], { timeoutMs: 60_000 });
  assert.deepStrictEqual(run, { outcome: 'finished', stdout: 'hi', stderr: '' });
});

test('a missing program is missing', async () => {
  const run = await runNativeProgram('/nonexistent/briefrender-no-such-program', [], { timeoutMs: 60_000 });
  assert.deepStrictEqual(run, { outcome: 'missing' });
});

test('standard input is closed', async () => {
  const script = "let n = 0; process.stdin.on('data', (c) => { n += c.length; }); process.stdin.on('end', () => process.stdout.write(String(n)));";
  const run = await runNativeProgram(NODE, ['-e', script], { timeoutMs: 60_000 });
  assert.equal(run.outcome, 'finished');
  assert.ok(run.outcome === 'finished' && run.stdout === '0');
});

test('a failing program gives its exit code and error output', async () => {
  const run = await runNativeProgram(NODE, ['-e', "process.stderr.write('bad\\n'); process.exit(3)"], { timeoutMs: 60_000 });
  assert.deepStrictEqual(run, { outcome: 'exited', exitCode: 3, stderr: 'bad\n' });
});

test('a program past its time limit is stopped', async () => {
  const startedAt = Date.now();
  const run = await runNativeProgram(NODE, ['-e', 'setTimeout(() => {}, 30000)'], { timeoutMs: 300 });
  assert.deepStrictEqual(run, { outcome: 'timed_out', timeoutMs: 300 });
  assert.ok(Date.now() - startedAt < 5000);
});

test('stdout beyond the limit is dropped', async () => {
  const run = await runNativeProgram(NODE, ['-e', "process.stdout.write('x'.repeat(100))"], { timeoutMs: 60_000, maxStdoutBytes: 10 });
  assert.ok(run.outcome === 'finished' && run.stdout === 'x'.repeat(10));
});

// FFmpeg reads untrusted pictures, so it must not see a provider key set for the plan step.
test('the program sees PATH and no other variable of the parent', async () => {
  const sentinelName = 'BRIEFRENDER_TEST_SENTINEL';
  process.env[sentinelName] = 'must-not-reach-the-child';
  try {
    const run = await runNativeProgram(NODE, ['-e', 'process.stdout.write(JSON.stringify(Object.keys(process.env)))'], { timeoutMs: 60_000 });
    assert.ok(run.outcome === 'finished', JSON.stringify(run));
    const names = JSON.parse(run.stdout) as string[];
    // Only counts and the sentinel's presence are printed on failure, never the parent's names.
    assert.ok(!names.includes(sentinelName), `the sentinel reached the child, with ${names.length} variables in all`);
    assert.deepStrictEqual(names.length, 1, `the child saw ${names.length} variables`);
    assert.ok(names.includes('PATH'));
  } finally {
    delete process.env[sentinelName];
  }
});
