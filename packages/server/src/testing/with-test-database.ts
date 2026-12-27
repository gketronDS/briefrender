// Runs test files against a throwaway PostgreSQL:
//   node packages/server/src/testing/with-test-database.ts <test file pattern> ...
// The exit code is the tests' own. The cluster is removed on success, failure and Ctrl-C.
import { spawn } from 'node:child_process';
import type { ChildProcess } from 'node:child_process';
import { findPostgresPrograms, startTestCluster, withoutPostgresSettings } from './postgres-cluster.ts';

let runningTests: ChildProcess | null = null;
let wasInterrupted = false;

// A signal only ends the tests; the code below then removes the cluster as after any other run.
for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP'] as const) {
  process.on(signal, () => {
    wasInterrupted = true;
    runningTests?.kill(signal);
  });
}

function runTests(patterns: string[], env: NodeJS.ProcessEnv): Promise<number> {
  return new Promise((resolve, reject) => {
    runningTests = spawn(process.execPath, ['--test', ...patterns], { stdio: 'inherit', env });
    runningTests.on('error', reject);
    // A child ended by a signal has no exit code; that is a failure too.
    runningTests.on('exit', (code) => resolve(code ?? 1));
  });
}

async function main(patterns: string[]): Promise<number> {
  const found = await findPostgresPrograms(process.env);
  if ('problem' in found) {
    console.error(found.problem);
    return 1;
  }
  const cluster = await startTestCluster(found.folder);
  try {
    if (wasInterrupted) {
      return 1;
    }
    const env = { ...withoutPostgresSettings(process.env), BRIEFRENDER_PG_BIN: found.folder, BRIEFRENDER_TEST_DATABASE_URL: cluster.url };
    return await runTests(patterns, env);
  } finally {
    await cluster.stop();
  }
}

try {
  process.exitCode = await main(process.argv.slice(2));
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
}
