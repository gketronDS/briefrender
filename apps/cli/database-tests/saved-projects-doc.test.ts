// Runs the commands of docs/saved-projects.md as they are written, in one shell, against the
// throwaway PostgreSQL. So the document cannot promise something that does not work.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmod, mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const REPOSITORY = fileURLToPath(new URL('../../..', import.meta.url));
const ANY_ID = /[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}/g;

// What stands between ```<language> and ```.
function blocks(document: string, language: string): string[] {
  return [...document.matchAll(new RegExp(`^\`\`\`${language}\n(.*?)^\`\`\`$`, 'gms'))].map(([, text]) => text as string);
}

// Homebrew and Docker are left out, so the Homebrew way is run without its installation. The
// address of the Docker way is replaced by the later one before anything uses it. The id that `create`
// prints and the fingerprint that `inspect` prints are remembered for the lines after them, as the
// reader would copy them, and the database is reached through the test server's own socket.
function asScript(commands: string): string {
  return commands
    .split('\n')
    .filter((line) => !/^(brew|docker) |brew --prefix/.test(line))
    .map((line) => {
      if (line.includes(' project create ')) {
        return `${line} > created; cat created; id=$(sed -n 's/^Created project \\([0-9a-f-]*\\).*/\\1/p' created)`;
      }
      if (line.includes(' inspect ')) {
        return `${line} > inspected; cat inspected; fingerprint=$(sed -n 's/^For the next edit: .*"base_fingerprint": "\\([0-9a-f]*\\)".*/\\1/p' inspected)`;
      }
      return line;
    })
    .join('\n')
    .replaceAll('<project-id>', '"$id"')
    .replaceAll('<fingerprint>', '$fingerprint')
    .replaceAll('postgresql://localhost/', 'postgresql:///');
}

test('every command of the document works, and answers as shown', { timeout: 180_000 }, async (t) => {
  const { BRIEFRENDER_TEST_DATABASE_URL: clusterUrl, BRIEFRENDER_PG_BIN: programs } = process.env;
  assert.ok(clusterUrl !== undefined && programs !== undefined, 'Run the database tests with `npm run test:database`.');
  const folder = await mkdtemp(join(tmpdir(), 'briefrender-doc-'));
  t.after(() => rm(folder, { recursive: true, force: true }));
  await symlink(join(REPOSITORY, 'apps'), join(folder, 'apps'));
  // Stands for npm: drops the words `run cli --` and starts the command line.
  const bin = join(folder, 'bin');
  await mkdir(bin);
  await writeFile(join(bin, 'npm'), `#!/bin/sh\nshift 3\nexec '${process.execPath}' '${join(REPOSITORY, 'apps/cli/src/main.ts')}' "$@"\n`);
  await chmod(join(bin, 'npm'), 0o755);

  const document = await readFile(join(REPOSITORY, 'docs/saved-projects.md'), 'utf8');
  const script = blocks(document, 'sh').map(asScript).join('');
  const socketFolder = new URL(clusterUrl.replace('@/', '@localhost/')).searchParams.get('host') ?? '';
  const env = { PATH: [bin, programs, process.env.PATH].join(delimiter), HOME: folder, PGHOST: socketFolder, PGUSER: 'briefrender_test' };
  const run = spawnSync('sh', ['-ec', script], { cwd: folder, env, encoding: 'utf8' });
  assert.equal(run.status, 0, run.stdout + run.stderr);

  const printed = run.stdout.replaceAll(ANY_ID, 'ID').split('\n');
  for (const line of blocks(document, 'text').join('').trimEnd().split('\n')) {
    assert.ok(printed.includes(line.replaceAll(ANY_ID, 'ID')), `not printed: ${line}\n${run.stdout}`);
  }
  // The restored project is the one that was saved last.
  assert.equal(await readFile(join(folder, 'from-backup/plan.json'), 'utf8'), await readFile(join(folder, 'reopened/plan.json'), 'utf8'));
});
