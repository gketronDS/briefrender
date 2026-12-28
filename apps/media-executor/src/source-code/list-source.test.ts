import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { reasonToLeaveOut } from './left-out.ts';
import { listSourceFolder } from './list-source.ts';

const scratch = await mkdtemp(join(tmpdir(), 'list-source-test-'));
after(() => rm(scratch, { recursive: true, force: true }));

test('files that often hold secrets are left out by name, in any case and at any depth', () => {
  const secret = [
    '.env', '.env.local', 'deploy/production.env', '.ENV', '.npmrc', 'certs/server.pem', 'server.key', 'id_rsa', 'id_ed25519.pub',
    '.ssh/config', '.aws/credentials', 'secrets/note.txt', 'infra/prod.tfvars', 'terraform.tfstate.backup', 'client_secret_1.json', 'service-account.yaml',
    'credentials', 'credentials.csv', '.vault-token', 'auth.json', 'local.settings.json', 'passwords.txt', 'token.txt', 'kubeconfig', 'env.production', 'prod.env.bak', '.npmrc.bak', '.npmrc~',
    '.s3cfg', 'rclone.conf', 'shop-firebase-adminsdk-1.json', '.bash_history', 'cert.crt',
  ];
  for (const path of secret) {
    assert.equal(reasonToLeaveOut(path, []), 'may hold secrets', path);
  }
  for (const path of ['src/environment.ts', 'src/secrets.ts', 'src/keys.ts', 'src/token.ts', 'src/env.ts', 'README.md', 'src/output.ts']) {
    assert.equal(reasonToLeaveOut(path, []), null, path);
  }
  assert.equal(reasonToLeaveOut('node_modules/a/index.js', []), 'made by a tool');
  assert.equal(reasonToLeaveOut('src/old/a.ts', ['src/old']), 'excluded by you');
  assert.equal(reasonToLeaveOut('src/old/a.ts', ['SRC/Old']), 'excluded by you');
  assert.equal(reasonToLeaveOut('src/older/a.ts', ['src/old']), null);
});

test('the list names each file and each thing left out, and goes into no folder that is left out', async () => {
  const folder = join(scratch, 'shop');
  await mkdir(join(folder, 'src', 'old'), { recursive: true });
  await mkdir(join(folder, '.git'));
  await writeFile(join(folder, '.git', 'config'), 'x');
  await writeFile(join(folder, 'src', 'b.ts'), 'four');
  await writeFile(join(folder, 'src', 'a.ts'), '');
  await writeFile(join(folder, 'src', 'old', 'c.ts'), 'x');
  await writeFile(join(folder, 'src', 'back\\slash.ts'), 'x');
  // Out of the folder, and back to its top, which would never end.
  await symlink(scratch, join(folder, 'outside'));
  await symlink(folder, join(folder, 'src', 'again'));
  assert.deepEqual(await listSourceFolder(folder, ['src/old']), {
    files: [{ path: 'src/a.ts', bytes: 0 }, { path: 'src/b.ts', bytes: 4 }],
    leftOut: [
      { path: '.git', reason: 'made by a tool' },
      { path: 'outside', reason: 'a symbolic link' },
      { path: 'src/again', reason: 'a symbolic link' },
      { path: 'src/back\\slash.ts', reason: 'name cannot be used' },
      { path: 'src/old', reason: 'excluded by you' },
    ],
    isCutShort: false,
  });
  const short = await listSourceFolder(folder, [], 2);
  assert.equal(short.isCutShort, true);
  assert.ok(short.files.length + short.leftOut.length <= 2);
});
