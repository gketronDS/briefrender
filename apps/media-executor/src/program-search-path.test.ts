import assert from 'node:assert/strict';
import { chmod, mkdtemp, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { runNativeProgram } from './native-program.ts';
import { programSearchPath } from './program-search-path.ts';
import { renderSlideImages } from './slide-images.ts';

test('only absolute folders are searched, and the usual ones when none is left', () => {
  assert.equal(programSearchPath('/opt/tools:/usr/bin', 'linux'), '/opt/tools:/usr/bin');
  assert.equal(programSearchPath('/usr/bin::/bin:.:bin:', 'linux'), '/usr/bin:/bin');
  assert.equal(programSearchPath('', 'linux'), '/usr/local/bin:/usr/bin:/bin');
});

// Runs `body` in a folder that holds a program of this name, with PATH not set. Returns the
// folder's files: the program writes a file named 'ran' when it is started.
async function filesAfterRunWithoutPath(programName: string, body: (folder: string) => Promise<unknown>): Promise<string[]> {
  const folder = await mkdtemp(join(tmpdir(), 'briefrender-path-test-'));
  const savedFolder = process.cwd();
  const savedPath = process.env.PATH;
  try {
    await writeFile(join(folder, programName), `#!/bin/sh\n: > '${folder}/ran'\n`);
    await chmod(join(folder, programName), 0o755);
    process.chdir(folder);
    delete process.env.PATH;
    await body(folder);
    return await readdir(folder);
  } finally {
    process.chdir(savedFolder);
    if (savedPath !== undefined) process.env.PATH = savedPath;
    await rm(folder, { recursive: true, force: true });
  }
}

test('with PATH not set, a program in the current folder does not run', async () => {
  const name = 'briefrender-test-program';
  const fromNative = await filesAfterRunWithoutPath(name, () => runNativeProgram(name, [], { timeoutMs: 60_000 }));
  assert.deepStrictEqual(fromNative, [name]);
  const fromSlideImages = await filesAfterRunWithoutPath(name, (folder) =>
    renderSlideImages({ pptxBytes: new Uint8Array(), slideCount: 1, slideWidthEmu: 9144000, slideHeightEmu: 6858000, outputDir: join(folder, 'out') }, { soffice: name }),
  );
  assert.deepStrictEqual(fromSlideImages, [name]);
});

test('on a Mac, the folder of the LibreOffice app is searched last', () => {
  assert.equal(programSearchPath('/usr/bin:/bin', 'darwin'), '/usr/bin:/bin:/Applications/LibreOffice.app/Contents/MacOS');
});
