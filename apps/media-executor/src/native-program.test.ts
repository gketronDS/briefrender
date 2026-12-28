import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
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

// Node throws for this one instead of reporting it as an event.
test('a program that the system refuses to start is not_started', async () => {
  const run = await runNativeProgram(NODE, ['x'.repeat(4_000_000)], { timeoutMs: 60_000 });
  assert.deepStrictEqual(run, { outcome: 'not_started', reason: 'E2BIG' });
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

test('a program is stopped when the caller aborts', async () => {
  const stopping = new AbortController();
  const startedAt = Date.now();
  setTimeout(() => stopping.abort(), 300);
  const run = await runNativeProgram(NODE, ['-e', 'setTimeout(() => {}, 30000)'], { timeoutMs: 60_000, signal: stopping.signal });
  assert.deepStrictEqual(run, { outcome: 'interrupted' });
  assert.ok(Date.now() - startedAt < 5000);
  // A program asked for after that is not started.
  const next = await runNativeProgram(NODE, ['-e', ''], { timeoutMs: 60_000, signal: stopping.signal });
  assert.deepStrictEqual(next, { outcome: 'interrupted' });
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

// SIGTERM first, then SIGKILL 2 s later for a program that ignores it. The test's own limit
// (10 s) turns a missing SIGKILL into a failure rather than a hang; the shell is then killed by
// its process id (when the test ends, or when its limit aborts it), so a failure leaves nothing.
test('a program that ignores SIGTERM is killed after the time limit', { timeout: 10_000 }, async (context) => {
  const scratch = await mkdtemp(join(tmpdir(), 'briefrender-native-test-'));
  const pidFile = join(scratch, 'pid');
  const killShell = async (): Promise<void> => {
    const pid = Number((await readFile(pidFile, 'utf8').catch(() => '')).trim());
    if (pid > 0) {
      try {
        process.kill(pid, 'SIGKILL');
      } catch {
        // Already gone: the expected case.
      }
    }
    await rm(scratch, { recursive: true, force: true });
  };
  context.signal.addEventListener('abort', () => void killShell());

  const script = `trap '' TERM; echo $$ > '${pidFile}'; while :; do sleep 0.1; done`;
  const startedAt = Date.now();
  try {
    const run = await runNativeProgram('sh', ['-c', script], { timeoutMs: 300 });
    assert.deepStrictEqual(run, { outcome: 'timed_out', timeoutMs: 300 });
    assert.ok(Date.now() - startedAt < 5000, `took ${Date.now() - startedAt} ms`);
  } finally {
    await killShell();
  }
});

// Runs `script` with a time limit in a Node process of its own, and gives what came of it and how
// long that process lived. The helper that the script leaves behind sleeps for 20 seconds.
async function lifeOfCaller(script: string): Promise<{ printed: string; livedMs: number }> {
  const nativeProgram = new URL('./native-program.ts', import.meta.url).href;
  const caller = `
    const { runNativeProgram } = await import(${JSON.stringify(nativeProgram)});
    const run = await runNativeProgram('sh', ['-c', ${JSON.stringify(script)}], { timeoutMs: 300 });
    process.stdout.write(run.outcome);
  `;
  const startedAt = Date.now();
  const child = spawn(NODE, ['--input-type=module', '-e', caller], { stdio: ['ignore', 'pipe', 'inherit'] });
  let printed = '';
  child.stdout.setEncoding('utf8').on('data', (text: string) => (printed += text));
  await once(child, 'exit');
  return { printed, livedMs: Date.now() - startedAt };
}

for (const { name, script } of [
  { name: 'a stopped program', script: 'sleep 20 & wait' },
  { name: 'a program that has ended', script: 'sleep 20 & exit 0' },
]) {
  test(`a helper that ${name} left behind, and that holds its output, keeps nobody waiting`, { timeout: 30_000 }, async () => {
    const { printed, livedMs } = await lifeOfCaller(script);
    assert.equal(printed, 'timed_out');
    assert.ok(livedMs < 10_000, `${livedMs} ms`);
  });
}
