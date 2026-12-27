// Runs the real command against a local "GitHub"; see testing/try-world.ts.
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { access, chmod, mkdir, readFile, rename, rm, symlink, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { after, describe, test } from 'node:test';
import { setTimeout as wait } from 'node:timers/promises';
import { promisify } from 'node:util';
import { FIX_BRANCH } from './arguments.ts';
import { BRANCH, git, isRunning, makeWorld, pageCode, removeTemplate, until } from './testing/try-world.ts';

const run = promisify(execFile);
const WAITS = 'is not put in place';
// Several times the interval of the tests: time for a loop to do something it should not.
const SEVERAL_ROUNDS_MS = 700;

after(removeTemplate);

describe('npm run try', { concurrency: 6, timeout: 180_000 }, () => {
  test('starts, follows pushes and a force-push, and leaves the user\'s checkout alone', async (t) => {
    const world = await makeWorld(t);
    const before = [await git(world.checkout, 'rev-parse', 'HEAD'), await git(world.checkout, 'branch', '-a'), await git(world.checkout, 'status', '--porcelain')];
    const loop = world.start();
    const first = await world.pageIs('v1');
    assert.equal(first.jobFolder, world.jobFolder);
    await loop.says('Running ');
    assert.equal(loop.count('reload the page'), 0);
    assert.ok(loop.output.includes(`cd '${world.trying}'`), loop.output);

    const second = await world.pushPage('v2');
    await world.pageIs('v2');
    await loop.says(`Running ${second.slice(0, 7)} "page v2" from ${BRANCH}, since `);
    await loop.says('Copy any text you have not saved, then reload the page in your browser.');
    assert.equal(isRunning(first.pid), false);

    // The branch starts again from an older commit.
    await git(world.author, 'reset', '--quiet', '--hard', 'HEAD~1');
    const third = await world.pushPage('v3');
    await world.pageIs('v3');
    await loop.says('reload the page', 2);
    assert.equal(await git(world.trying, 'rev-parse', 'HEAD'), third);

    assert.equal(await loop.stop(), 0);
    assert.match(loop.output, /^Stopped: you pressed Ctrl-C\.$/m);
    const afterwards = [await git(world.checkout, 'rev-parse', 'HEAD'), await git(world.checkout, 'branch', '-a'), await git(world.checkout, 'status', '--porcelain')];
    assert.deepEqual(afterwards, before);
    assert.equal(await readFile(join(world.checkout, 'notes.txt'), 'utf8'), 'the user is writing here\n');
    assert.equal(await world.installCount(), 1);
  });

  test('runs the web app when the version has it, else the script editor, at the same address', async (t) => {
    const world = await makeWorld(t);
    const loop = world.start();
    assert.equal((await world.pageIs('v1')).command, 'script');
    await loop.says(`The page shows the video ${world.jobFolder}.`);

    await world.pushFiles('page v2', { 'apps/cli/src/app-command.ts': '', 'apps/cli/src/main.ts': pageCode('v2') });
    const app = await world.pageIs('v2');
    assert.deepEqual([app.command, app.jobFolder], ['app', dirname(world.jobFolder)]);
    await loop.says(`The page lists the videos in ${dirname(world.jobFolder)}; yours is first.`);

    await git(world.author, 'rm', '--quiet', 'apps/cli/src/app-command.ts');
    await world.pushPage('v3');
    assert.equal((await world.pageIs('v3')).command, 'script');
  });

  test('says once per version that it brings newer commands, unless the user has them', async (t) => {
    const world = await makeWorld(t);
    const NEWER = 'These commands (on, off, try) have a newer version.';
    const loop = world.start();
    await world.pageIs('v1');
    await world.pushFiles('page v2', { 'infra/local/x.ts': 'new', 'apps/cli/src/main.ts': pageCode('v2') });
    await world.pageIs('v2');
    await loop.says('Running ', 2);
    await wait(SEVERAL_ROUNDS_MS);
    assert.equal(loop.count(`${NEWER} When it is merged into main`), 1);
    await loop.stop();

    // The user pulled that, and has commits of their own, so the version is not newer than theirs.
    await world.push('main');
    await git(world.checkout, 'pull', '--quiet', world.github, 'main');
    await writeFile(join(world.checkout, 'infra/local/x.ts'), 'newer still');
    await git(world.checkout, 'commit', '--quiet', '-m', 'mine', 'infra/local/x.ts');
    const again = world.start();
    await world.pageIs('v2');
    await again.says('Running ');
    assert.equal(again.count(NEWER), 0);
    // The same files by way of another commit, as after a squash merge.
    await world.pushFiles('page v2b', { 'infra/local/x.ts': 'newer still', 'apps/cli/src/main.ts': pageCode('v2b') });
    await world.pageIs('v2b');
    await again.says('Running ', 2);
    assert.equal(again.count(NEWER), 0);
    await again.stop();

    await world.pushFiles('page v3', { 'infra/try-loop/y.ts': 'new', 'apps/cli/src/main.ts': pageCode('v3') });
    await world.push('main');
    const onMain = world.start(['--branch', 'main']);
    await onMain.says(`${NEWER} Get it with: npm run off, then git pull, then npm run on.`);
  });

  test('changed files hold the update until they are undone', async (t) => {
    const world = await makeWorld(t);
    const loop = world.start();
    const first = await world.pageIs('v1');
    await writeFile(join(world.trying, 'notes.txt'), 'mine\n');
    await writeFile(join(world.trying, '.DS_Store'), 'not in the way');
    await world.pushPage('v2');
    await loop.says(WAITS);
    await loop.says('  notes.txt\n');
    await wait(SEVERAL_ROUNDS_MS);
    assert.equal(loop.count(WAITS), 1);
    assert.equal((await world.page())?.pid, first.pid);
    assert.equal(await readFile(join(world.trying, 'notes.txt'), 'utf8'), 'mine\n');

    await git(world.trying, 'checkout', '--', 'notes.txt');
    await world.pageIs('v2');
  });

  test('a commit of the user\'s holds the update until the folder is deleted', async (t) => {
    const world = await makeWorld(t);
    const loop = world.start();
    await world.pageIs('v1');
    await writeFile(join(world.trying, 'notes.txt'), 'mine\n');
    await git(world.trying, 'commit', '--quiet', '-am', 'mine');
    const mine = await git(world.trying, 'rev-parse', 'HEAD');
    await world.pushPage('v2');
    await loop.says(`did not put there: ${mine.slice(0, 7)}`);
    await loop.says('git branch <name>');
    await wait(SEVERAL_ROUNDS_MS);
    assert.equal(await git(world.trying, 'rev-parse', 'HEAD'), mine);

    await rm(world.trying, { recursive: true });
    await world.pageIs('v2');
  });

  test('untracked and ignored files in the way hold the update and are not overwritten', async (t) => {
    const world = await makeWorld(t);
    const loop = world.start();
    const first = await world.pageIs('v1');
    await writeFile(join(world.trying, 'new.txt'), 'mine\n');
    await writeFile(join(world.trying, 'ignored.txt'), 'mine too\n');
    await writeFile(join(world.trying, 'folder'), 'a file where a folder goes\n');
    await mkdir(join(world.trying, 'file'));
    await writeFile(join(world.trying, 'file', 'inside.txt'), 'a folder where a file goes\n');
    await git(world.author, 'config', 'advice.addIgnoredFile', 'false');
    await writeFile(join(world.author, 'ignored.txt'), 'theirs\n');
    await git(world.author, 'add', '-f', 'ignored.txt');
    await world.pushFiles('page v2', { 'new.txt': 'theirs\n', 'folder/x.txt': 'x', file: 'x', 'apps/cli/src/main.ts': pageCode('v2') });
    await loop.says('has files of yours');
    for (const name of ['new.txt', 'ignored.txt', 'folder', 'file/inside.txt']) {
      await loop.says(`  ${name}\n`);
    }
    await wait(SEVERAL_ROUNDS_MS);
    assert.equal((await world.page())?.pid, first.pid, 'the page was stopped for an update that cannot happen');
    assert.equal(await readFile(join(world.trying, 'ignored.txt'), 'utf8'), 'mine too\n');

    for (const name of ['new.txt', 'ignored.txt', 'folder', 'file']) {
      await rename(join(world.trying, name), join(world.folder, name));
    }
    await world.pageIs('v2');
    assert.equal(await readFile(join(world.trying, 'new.txt'), 'utf8'), 'theirs\n');
  });

  test('installs only for a changed lock file, and again after an install that failed', async (t) => {
    const world = await makeWorld(t);
    const loop = world.start();
    await world.pageIs('v1');
    await world.pushPage('v2');
    await world.pageIs('v2');
    assert.equal(await world.installCount(), 1);

    await writeFile(join(world.folder, 'install-fails'), '');
    await world.pushFiles('page v3', { 'package-lock.json': '{"lock":2}\n', 'apps/cli/src/main.ts': pageCode('v3') });
    await loop.says('the packages could not be installed', 4);
    await loop.says('Ctrl-C and the same command try this version again.');
    await wait(SEVERAL_ROUNDS_MS);
    assert.equal(await world.installCount(), 5, 'one install and three more tries');
    assert.equal(await world.page(), null);

    await rm(join(world.folder, 'install-fails'));
    await world.pushPage('v4');
    await world.pageIs('v4');
    assert.equal(await world.installCount(), 6);
  });

  test('an install that fails for a moment is repeated without a new push', async (t) => {
    const world = await makeWorld(t);
    await writeFile(join(world.folder, 'install-fails'), '');
    const loop = world.start();
    await loop.says('the packages could not be installed');
    await rm(join(world.folder, 'install-fails'));
    await world.pageIs('v1');
  });

  test('while another program holds the Git index, the page runs on and the update follows', async (t) => {
    const world = await makeWorld(t);
    const loop = world.start();
    const first = await world.pageIs('v1');
    const indexLock = join(world.checkout, '.git/worktrees/trying/index.lock');
    await writeFile(indexLock, '');
    await world.pushPage('v2');
    await loop.says(WAITS);
    await wait(SEVERAL_ROUNDS_MS);
    assert.equal(loop.count(WAITS), 1);
    assert.equal((await world.page())?.pid, first.pid);
    await rm(indexLock);
    await world.pageIs('v2');
  });

  test('a checkout that Git refuses is tried again, less and less often', async (t) => {
    const world = await makeWorld(t);
    const loop = world.start();
    await world.pageIs('v1');
    // Git hides this change from `git status`, but does not overwrite it.
    await git(world.trying, 'update-index', '--assume-unchanged', 'notes.txt');
    await writeFile(join(world.trying, 'notes.txt'), 'mine\n');
    await world.pushFiles('page v2', { 'notes.txt': 'theirs\n', 'apps/cli/src/main.ts': pageCode('v2') });
    await loop.says('could not put version');
    await wait(1_500);
    const restarts = loop.count('restarting the page');
    assert.ok(restarts >= 2 && restarts <= 4, loop.output);
    assert.equal(loop.count('could not put version'), 1);
    assert.equal(await readFile(join(world.trying, 'notes.txt'), 'utf8'), 'mine\n');

    await writeFile(join(world.trying, 'notes.txt'), 'as committed\n');
    await git(world.trying, 'update-index', '--no-assume-unchanged', 'notes.txt');
    await world.pageIs('v2');
  });

  test('a change made while the page is ending is not carried into the new version', async (t) => {
    const world = await makeWorld(t);
    const slowPage = pageCode('slow').replace('() => process.exit(0)', '() => setTimeout(() => process.exit(0), 1000)');
    const slow = await world.pushFiles('slow', { 'apps/cli/src/main.ts': slowPage });
    const loop = world.start();
    await world.pageIs('slow');
    await world.pushPage('v2');
    await loop.says('restarting the page');
    await writeFile(join(world.trying, 'notes.txt'), 'mine\n');
    await loop.says(WAITS);
    assert.equal(await git(world.trying, 'rev-parse', 'HEAD'), slow);
    await world.pageIs('slow');
    await git(world.trying, 'checkout', '--', 'notes.txt');
    await world.pageIs('v2');
  });

  test('a crash between a checkout and its record is not taken for a commit of the user\'s', async (t) => {
    const world = await makeWorld(t);
    const loop = world.start();
    await world.pageIs('v1');
    await loop.stop();
    const second = await world.pushPage('v2');
    await git(world.checkout, 'fetch', '--quiet', world.github, BRANCH);
    await git(world.checkout, 'update-ref', 'refs/try/next', second);
    await git(world.trying, 'checkout', '--quiet', '--detach', second);
    await world.pushPage('v3');
    world.start();
    await world.pageIs('v3');
  });

  test('a crash during the first checkout heals, and other worktrees keep their records', async (t) => {
    const world = await makeWorld(t);
    const other = join(world.folder, 'other');
    await git(world.checkout, 'worktree', 'add', '--quiet', '--detach', other);
    await writeFile(join(other, 'staged.txt'), 'staged\n');
    await git(other, 'add', 'staged.txt');
    // Out of reach, like a disk that is not mounted.
    await rename(other, `${other}.away`);
    const earlier = world.start();
    await world.pageIs('v1');
    await earlier.stop();
    await rm(world.trying, { recursive: true });
    // What Git leaves behind when it is killed during `worktree add`.
    await writeFile(join(world.checkout, '.git/worktrees/trying/locked'), 'initializing');

    world.start();
    await world.pageIs('v1');
    await rename(`${other}.away`, other);
    assert.equal(await git(other, 'status', '--porcelain'), 'A  staged.txt');
  });

  test('a folder that comes back while its record is removed is not deleted', async (t) => {
    const world = await makeWorld(t);
    const earlier = world.start();
    await world.pageIs('v1');
    await earlier.stop();
    const mine = join(world.trying, 'mine.txt');
    await writeFile(mine, 'mine');
    const away = `${world.trying}.away`;
    await rename(world.trying, away);
    // In place of Git: puts the folder back just before its record is removed.
    const programs = join(world.folder, 'programs');
    const { stdout: realGit } = await run('sh', ['-c', 'command -v git']);
    await mkdir(programs);
    await writeFile(join(programs, 'git'), `#!/bin/sh\ncase "$*" in *"worktree remove"*) mv '${away}' '${world.trying}';; esac\nexec '${realGit.trim()}' "$@"\n`);
    await chmod(join(programs, 'git'), 0o755);

    world.start(undefined, { PATH: `${programs}:${process.env.PATH}` });
    await until('the folder is back', () => access(world.trying).then(() => true, () => false));
    await world.pageIs('v1');
    assert.equal(await readFile(mine, 'utf8'), 'mine');
  });

  test('hooks of the repository do not run', async (t) => {
    const world = await makeWorld(t);
    const hook = join(world.checkout, '.git/hooks/post-checkout');
    const trace = join(world.folder, 'hook-ran');
    await mkdir(join(world.checkout, '.git/hooks'), { recursive: true });
    await writeFile(hook, `#!/bin/sh\n: > '${trace}'\n`);
    await chmod(hook, 0o755);
    world.start();
    await world.pageIs('v1');
    await world.pushPage('v2');
    await world.pageIs('v2');
    await assert.rejects(access(trace));
  });

  test('refuses to start when the Git settings send the address elsewhere', async (t) => {
    const world = await makeWorld(t);
    await git(world.checkout, 'config', 'url.https://me:SECRET@example.com/.insteadOf', world.github);
    const loop = world.start();
    assert.equal(await loop.ended, 1);
    assert.match(loop.output, /^Stopped: your Git settings send the address .* to another place/m);
    // Such a setting is a usual way to store a GitHub token.
    assert.ok(!loop.output.includes('SECRET'), loop.output);
  });

  test('without --branch, follows main and the fix branch, whichever is newer', async (t) => {
    const world = await makeWorld(t);
    await world.push(FIX_BRANCH);
    const loop = world.start([]);
    await world.pageIs('v1');
    await loop.says('"start" from main, since');
    assert.equal(loop.count('are not in this version yet'), 0);

    await world.commit('page v2', { 'apps/cli/src/main.ts': pageCode('v2') });
    await world.push(FIX_BRANCH);
    await world.pageIs('v2');
    await loop.says(`"page v2" from ${FIX_BRANCH}, since`);

    // The fix is merged.
    await world.commit('page v3', { 'apps/cli/src/main.ts': pageCode('v3') });
    await world.push('main');
    await world.pageIs('v3');
    await loop.says('"page v3" from main, since');
    assert.equal(loop.count('are not in this version yet'), 0);

    // Main moves on without a fix that was committed before.
    await git(world.author, 'checkout', '--quiet', '-b', 'fix');
    await world.commit('page v4', { 'apps/cli/src/main.ts': pageCode('v4') });
    await git(world.author, 'checkout', '--quiet', 'main');
    await world.commit('page v5', { 'apps/cli/src/main.ts': pageCode('v5') });
    await git(world.author, 'push', '--quiet', '--atomic', world.github, 'main', `fix:${FIX_BRANCH}`);
    await world.pageIs('v5');
    await loop.says('are not in this version yet');
    await wait(SEVERAL_ROUNDS_MS);
    assert.equal(loop.count('are not in this version yet'), 1);

    // The fix branch is deleted, and later started again.
    await git(world.author, 'push', '--quiet', world.github, `:${FIX_BRANCH}`);
    await loop.says(`There is no branch ${FIX_BRANCH} on GitHub, so only main is followed.`);
    await wait(SEVERAL_ROUNDS_MS);
    assert.equal(loop.count('There is no branch'), 1);
    await world.commit('page v6', { 'apps/cli/src/main.ts': pageCode('v6') });
    await world.push(FIX_BRANCH);
    await world.pageIs('v6');
  });

  test('says so when the running main does not get an older fix that was just pushed', async (t) => {
    const world = await makeWorld(t);
    const older = await world.commit('older fix', { 'notes.txt': 'fix\n' });
    await git(world.author, 'reset', '--quiet', '--hard', 'HEAD~1');
    await world.commit('page v2', { 'apps/cli/src/main.ts': pageCode('v2') });
    await world.push('main');
    const loop = world.start([]);
    await world.pageIs('v2');
    await git(world.author, 'push', '--quiet', world.github, `${older}:refs/heads/${FIX_BRANCH}`);
    await loop.says(`Fixes on ${FIX_BRANCH} are not in this version yet`);
  });

  test('--branch follows that branch alone; offline, only a version of a followed branch runs', async (t) => {
    const world = await makeWorld(t);
    const loop = world.start();
    await world.pageIs('v1');
    await world.commit('page v2', { 'apps/cli/src/main.ts': pageCode('v2') });
    await world.push('main');
    await wait(SEVERAL_ROUNDS_MS);
    assert.equal((await world.page())?.version, 'v1');
    await loop.stop();

    const both = world.start([]);
    await world.pageIs('v2');
    await both.stop();
    await rename(world.github, `${world.github}.away`);
    const alone = world.start();
    assert.equal(await alone.ended, 1);
    world.start([]);
    await world.pageIs('v2');
  });

  test('a page that does not start, or ends by itself, waits for the next push', async (t) => {
    const world = await makeWorld(t);
    const loop = world.start();
    await world.pageIs('v1');
    await world.pushFiles('broken', { 'apps/cli/src/main.ts': 'console.error("the fault"); process.exit(1);' });
    await loop.says('the page ended before it had started');
    await wait(SEVERAL_ROUNDS_MS);
    assert.equal(loop.count('the fault'), 1);

    await world.pushPage('v3');
    await world.pageIs('v3');
    await fetch(`http://127.0.0.1:${world.port}/crash`).catch(() => undefined);
    await loop.says('ended by itself');
    await wait(SEVERAL_ROUNDS_MS);
    assert.equal(await world.page(), null);
    await world.pushPage('v4');
    await world.pageIs('v4');
    assert.equal(loop.count('ended by itself'), 1);
  });

  test('keys do not reach the page', async (t) => {
    const world = await makeWorld(t);
    world.start(undefined, { ANTHROPIC_API_KEY: 'secret-1', ELEVENLABS_API_KEY: 'secret-2', GITHUB_TOKEN: 'secret-3', LC_TIME: 'C' });
    await world.pageIs('v1');
    const environment = await readFile(join(world.jobFolder, 'page-environment.json'), 'utf8');
    assert.ok(!environment.includes('secret'), environment);
    assert.equal(JSON.parse(environment).LC_TIME, 'C');
  });

  test('says once that GitHub or the branch is gone, and once that it is back', async (t) => {
    const world = await makeWorld(t);
    const loop = world.start();
    const first = await world.pageIs('v1');
    await rename(world.github, `${world.github}.away`);
    await loop.says('GitHub cannot be reached');
    await wait(SEVERAL_ROUNDS_MS);
    await rename(`${world.github}.away`, world.github);
    await loop.says('GitHub can be reached again');
    assert.equal(loop.count('GitHub cannot be reached'), 1);

    await git(world.author, 'push', '--quiet', world.github, `:${BRANCH}`);
    await loop.says(`There is no branch ${BRANCH}`);
    await wait(SEVERAL_ROUNDS_MS);
    assert.equal(loop.count('There is no branch'), 1);
    assert.equal((await world.page())?.pid, first.pid);
    await world.pushPage('v2');
    await world.pageIs('v2');
  });

  test('without GitHub at the start, only an earlier version of the same branch runs', async (t) => {
    const world = await makeWorld(t);
    await git(world.author, 'push', '--quiet', world.github, 'main:other');
    await rename(world.github, `${world.github}.away`);
    const nothingYet = world.start();
    assert.equal(await nothingYet.ended, 1);
    assert.match(nothingYet.output, /^Stopped: GitHub cannot be reached/m);

    await rename(`${world.github}.away`, world.github);
    const online = world.start();
    await world.pageIs('v1');
    await online.stop();
    await rename(world.github, `${world.github}.away`);
    const otherBranch = world.start(['--branch', 'other']);
    assert.equal(await otherBranch.ended, 1);
    assert.match(otherBranch.output, /^Stopped: GitHub cannot be reached/m);

    const sameBranch = world.start();
    await world.pageIs('v1');
    await sameBranch.says('Running the version that was fetched last.');
    await rename(`${world.github}.away`, world.github);
    await world.pushPage('v2');
    await world.pageIs('v2');
  });

  test('a branch that does not exist at the start ends the command', async (t) => {
    const world = await makeWorld(t);
    const loop = world.start(['--branch', 'nowhere']);
    assert.equal(await loop.ended, 1);
    assert.match(loop.output, /^Stopped: There is no branch nowhere on GitHub\.$/m);
  });

  test('changes that are there at the start are run, not replaced', async (t) => {
    const world = await makeWorld(t);
    const earlier = world.start();
    await world.pageIs('v1');
    await earlier.stop();
    await writeFile(join(world.trying, 'apps/cli/src/main.ts'), pageCode('mine'));

    const newest = world.start();
    await world.pageIs('mine');
    await newest.says('The page runs with your changes;');
    await newest.stop();

    await world.pushPage('v2');
    const behind = world.start();
    await behind.says(WAITS);
    await world.pageIs('mine');
    await git(world.trying, 'checkout', '--', '.');
    await world.pageIs('v2');
  });

  test('another branch can be tried, also where Git cannot keep both names', async (t) => {
    const world = await makeWorld(t);
    const loop = world.start();
    await world.pageIs('v1');
    await loop.stop();
    await git(world.author, 'push', '--quiet', world.github, `:${BRANCH}`);
    await world.commit('page v2', { 'apps/cli/src/main.ts': pageCode('v2') });
    await world.push(`${BRANCH}/more`);
    world.start(['--branch', `${BRANCH}/more`]);
    await world.pageIs('v2');
  });

  test('refuses names that are no plain branch name', async (t) => {
    const world = await makeWorld(t);
    // So that @{-1} means something to Git.
    await git(world.checkout, 'checkout', '--quiet', '-b', 'second');
    for (const name of ['--upload-pack=touch x', '-', '@{-1}', 'a..b', 'a b', 'x:refs/heads/main', 'refs/*', 'a\u001b[31mb', '']) {
      const loop = world.start([`--branch=${name}`]);
      assert.equal(await loop.ended, 2, name);
      assert.match(loop.output, /^Stopped: ".*" is not a branch name\.$/m);
      assert.ok(!loop.output.includes('\u001b'), name);
      assert.equal(await world.page(), null);
    }
  });

  test('odd names that Git allows are looked up exactly as typed', async (t) => {
    const world = await makeWorld(t);
    for (const name of ['@', '+main']) {
      const loop = world.start([`--branch=${name}`]);
      assert.equal(await loop.ended, 1, name);
      assert.ok(loop.output.includes(`Stopped: There is no branch ${name} on GitHub.`), loop.output);
    }
  });

  test('a commit subject cannot send codes to the terminal', async (t) => {
    const world = await makeWorld(t);
    const loop = world.start();
    await world.pageIs('v1');
    await world.pushFiles('evil \u001b[2J\u202e text\rStopped: no', { 'notes.txt': 'x\n' });
    await loop.says('evil \\u001b[2J\\u202e text');
    assert.doesNotMatch(loop.output, /[\u001b\u202e\r]/);
  });

  for (const [signal, expectedExitCode] of [['SIGINT', 0], ['SIGTERM', 143], ['SIGHUP', 129]] as const) {
    test(`${signal} ends the page first`, async (t) => {
      const world = await makeWorld(t);
      const loop = world.start();
      const page = await world.pageIs('v1');
      await loop.says('Running ');
      loop.child.kill(signal);
      assert.equal(await loop.ended, expectedExitCode, loop.output);
      assert.equal(isRunning(page.pid), false);
      assert.equal(loop.count('Stopped: '), 1);
    });
  }

  test('Ctrl-C ends an install, which is then repeated at the next start', async (t) => {
    const world = await makeWorld(t);
    await writeFile(join(world.folder, 'install-hangs'), '');
    const loop = world.start();
    await until('an install', async () => (await world.installCount()) === 1);
    assert.equal(await loop.stop(), 0);
    await rm(join(world.folder, 'install-hangs'));
    world.start();
    await world.pageIs('v1');
    assert.equal(await world.installCount(), 2);
  });

  test('a page that takes long to end is waited for; a second Ctrl-C ends at once', async (t) => {
    const world = await makeWorld(t);
    const slowPage = pageCode('slow').replace("process.on('SIGTERM', () => process.exit(0))", "process.on('SIGTERM', () => {})");
    await world.pushFiles('slow', { 'apps/cli/src/main.ts': slowPage });
    const loop = world.start();
    const page = await world.pageIs('slow');
    await world.pushPage('v2');
    await loop.says('The page is finishing work that has begun.');
    loop.child.kill('SIGINT');
    // The same press, passed on by npm a moment later.
    await wait(100);
    loop.child.kill('SIGINT');
    await loop.says('Press Ctrl-C again to end at once.');
    assert.equal(isRunning(page.pid), true);
    loop.child.kill('SIGINT');
    assert.equal(await loop.ended, 130);
    assert.match(loop.output, /^Stopped: at once/m);
    await until('the page has ended', () => !isRunning(page.pid));
  });

  test('a second loop is refused, and a lock left by a crash is no obstacle', async (t) => {
    const world = await makeWorld(t);
    const loop = world.start();
    const page = await world.pageIs('v1');
    const second = world.start();
    assert.equal(await second.ended, 1);
    assert.match(second.output, /^Stopped: this command is already running/m);

    loop.child.kill('SIGKILL');
    await loop.ended;
    // A killed loop cannot end its page. The next one says what is wrong.
    const blocked = world.start();
    assert.equal(await blocked.ended, 1);
    assert.match(blocked.output, new RegExp(`^Stopped: port ${world.port} is in use`, 'm'));
    process.kill(page.pid, 'SIGKILL');
    await until('the old page has ended', () => !isRunning(page.pid));
    world.start();
    await world.pageIs('v1');
  });

  test('refuses a folder or link named trying that is not its own', async (t) => {
    const world = await makeWorld(t);
    await mkdir(world.trying);
    await writeFile(join(world.trying, 'mine.txt'), 'mine');
    const loop = world.start();
    assert.equal(await loop.ended, 1);
    assert.match(loop.output, /^Stopped: .*is not this repository's worktree/m);
    assert.equal(await readFile(join(world.trying, 'mine.txt'), 'utf8'), 'mine');

    await rm(world.trying, { recursive: true });
    await symlink(world.author, world.trying);
    const linked = world.start();
    assert.equal(await linked.ended, 1);
    assert.match(linked.output, /is not this repository's worktree/);
  });

  test('says in one sentence what is missing', async (t) => {
    const world = await makeWorld(t);
    const usage = world.start(['--port', '0']);
    assert.equal(await usage.ended, 2);
    assert.match(usage.output, /^Usage: npm run try/m);

    const noGit = world.start(undefined, { PATH: world.folder });
    assert.equal(await noGit.ended, 1);
    assert.match(noGit.output, /^Stopped: Git is not installed/m);

    await rm(join(world.jobFolder, 'plan.json'));
    const noPlan = world.start();
    assert.equal(await noPlan.ended, 1);
    assert.match(noPlan.output, /^Stopped: .*it has no plan\.json\.$/m);
    for (const loop of [usage, noGit, noPlan]) {
      assert.doesNotMatch(loop.output, /^\s+at /m);
    }
  });
});
