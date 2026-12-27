import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { chmod, mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { syncBuiltinESMExports } from 'node:module';
import os, { tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import { mock, test } from 'node:test';
import { pathToFileURL } from 'node:url';
import { crc32, deflateSync } from 'node:zlib';
import { readFixtureDeck } from './testing/fixture-decks.ts';
import { rezipWith } from './testing/stored-zip.ts';
import type { FixtureDeckName } from './testing/fixture-decks.ts';
import { expectedSlideImageSize, readPngSize, renderSlideImages } from './slide-images.ts';
import type { SlideImagesInput, SlideImagesResult } from './slide-images.ts';

// Slide sizes in EMU (914400 EMU to the inch).
const FOUR_BY_THREE = { slideWidthEmu: 9144000, slideHeightEmu: 6858000 };
const TEN_INCH_SIXTEEN_BY_NINE = { slideWidthEmu: 9144000, slideHeightEmu: 5143500 };

function sha256(bytes: Uint8Array): string {
  return createHash('sha256').update(bytes).digest('hex');
}

// Runs `body` with a fresh temporary folder, removed afterwards even when the test fails.
async function withTempDir<T>(body: (dir: string) => Promise<T>): Promise<T> {
  const dir = await mkdtemp(join(tmpdir(), 'slide-images-test-'));
  try {
    return await body(dir);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

// Writes an executable shell script standing in for soffice or pdftoppm.
async function writeFakeProgram(dir: string, name: string, script: string): Promise<string> {
  const programPath = join(dir, name);
  await writeFile(programPath, `#!/bin/sh\n${script}\n`);
  await chmod(programPath, 0o755);
  return programPath;
}

// Every .png file anywhere under `dir`.
async function pngFilesUnder(dir: string): Promise<string[]> {
  const entries = await readdir(dir, { recursive: true });
  return entries.filter((entry) => entry.endsWith('.png'));
}

async function inputFor(
  name: FixtureDeckName,
  slideCount: number,
  slideSize: { slideWidthEmu: number | null; slideHeightEmu: number | null },
  outputDir: string,
): Promise<SlideImagesInput> {
  const pptxBytes = await readFixtureDeck(name);
  return { pptxBytes, slideCount, ...slideSize, outputDir };
}

function assertUnavailable(result: SlideImagesResult, reason: string, detail: RegExp): void {
  assert.equal(result.status, 'unavailable', `expected unavailable, got ${JSON.stringify(result)}`);
  if (result.status !== 'unavailable') {
    return;
  }
  assert.equal(result.reason, reason);
  assert.match(result.detail, detail);
}

// The 24 bytes a PNG starts with: signature, IHDR length and type, width, height.
function pngHeader(width: number, height: number): Uint8Array {
  const bytes = new Uint8Array(24);
  bytes.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], 0);
  bytes.set([0, 0, 0, 13], 8);
  bytes.set(new TextEncoder().encode('IHDR'), 12);
  const view = new DataView(bytes.buffer);
  view.setUint32(16, width);
  view.setUint32(20, height);
  return bytes;
}

test('expectedSlideImageSize keeps 1920 wide and rounds the height', () => {
  assert.deepEqual(expectedSlideImageSize(12192000, 6858000), { width: 1920, height: 1080 });
  assert.deepEqual(expectedSlideImageSize(9144000, 6858000), { width: 1920, height: 1440 });
  assert.deepEqual(expectedSlideImageSize(9144000, 5143500), { width: 1920, height: 1080 });
  assert.deepEqual(expectedSlideImageSize(10692000, 7560000), { width: 1920, height: 1358 });
  assert.deepEqual(expectedSlideImageSize(6858000, 9144000), { width: 1920, height: 2560 });
});

test('readPngSize reads the IHDR size and returns null for other bytes', () => {
  assert.deepEqual(readPngSize(pngHeader(1920, 1080)), { width: 1920, height: 1080 });
  assert.deepEqual(readPngSize(pngHeader(1, 70000)), { width: 1, height: 70000 });
  assert.equal(readPngSize(pngHeader(1920, 1080).subarray(0, 23)), null);
  assert.equal(readPngSize(new Uint8Array([0xff, 0xd8, 0xff, 0xe0, ...new Array(30).fill(0)])), null);
  assert.equal(readPngSize(new Uint8Array(0)), null);
});

test('renders one PNG per slide, hidden slide included, at 1920x1440 for a 4:3 deck', async () => {
  await withTempDir(async (outputDir) => {
    const result = await renderSlideImages(await inputFor('basic-shapes', 3, FOUR_BY_THREE, outputDir));
    assert.equal(result.status, 'rendered', JSON.stringify(result));
    if (result.status !== 'rendered') {
      return;
    }
    assert.equal(result.widthPx, 1920);
    assert.equal(result.heightPx, 1440);
    assert.equal(result.images.length, 3);
    for (const image of result.images) {
      assert.equal(image.media_type, 'image/png');
      const stored = new Uint8Array(await readFile(join(outputDir, image.path as string)));
      assert.deepEqual(readPngSize(stored), { width: 1920, height: 1440 });
      assert.equal(sha256(stored), image.sha256);
    }
  });
});

test('renders a 10-inch 16:9 deck at exactly 1920x1080', async () => {
  await withTempDir(async (outputDir) => {
    const result = await renderSlideImages(
      await inputFor('real-world-quirks', 2, TEN_INCH_SIXTEEN_BY_NINE, outputDir),
    );
    assert.equal(result.status, 'rendered', JSON.stringify(result));
    if (result.status !== 'rendered') {
      return;
    }
    assert.equal(result.images.length, 2);
    for (const image of result.images) {
      const stored = new Uint8Array(await readFile(join(outputDir, image.path as string)));
      assert.deepEqual(readPngSize(stored), { width: 1920, height: 1080 });
    }
  });
});

test('missing soffice is reported, not substituted', async () => {
  await withTempDir(async (outputDir) => {
    const input = await inputFor('basic-shapes', 3, FOUR_BY_THREE, outputDir);
    const result = await renderSlideImages(input, { soffice: '/nonexistent/soffice' });
    assertUnavailable(result, 'soffice_missing', /^LibreOffice \(soffice\) was not found; install LibreOffice or put soffice on PATH$/);
    assert.deepEqual(await pngFilesUnder(outputDir), []);
  });
});

test('a temporary folder that cannot be used is reported, not thrown', async () => {
  await withTempDir(async (outputDir) => {
    const input = await inputFor('basic-shapes', 3, FOUR_BY_THREE, outputDir);
    const originalTmpdir = process.env.TMPDIR;
    // os.tmpdir() reads TMPDIR each time it is called, so this folder is used for the work folder.
    process.env.TMPDIR = join(outputDir, 'no-such-temporary-folder');
    try {
      const result = await renderSlideImages(input);
      assertUnavailable(result, 'work_folder_failed', /^cannot use the temporary folder .+ \(ENOENT\)$/);
    } finally {
      if (originalTmpdir === undefined) {
        delete process.env.TMPDIR;
      } else {
        process.env.TMPDIR = originalTmpdir;
      }
    }
    assert.deepEqual(await pngFilesUnder(outputDir), []);
  });
});

test('missing pdftoppm is reported', async () => {
  await withTempDir(async (outputDir) => {
    const input = await inputFor('basic-shapes', 3, FOUR_BY_THREE, outputDir);
    const result = await renderSlideImages(input, { pdftoppm: '/nonexistent/pdftoppm' });
    assertUnavailable(result, 'pdftoppm_missing', /^pdftoppm was not found; install poppler-utils$/);
    assert.deepEqual(await pngFilesUnder(outputDir), []);
  });
});

test('soffice exiting non-zero reports soffice_failed with its code and stderr', async () => {
  await withTempDir(async (dir) => {
    const soffice = await writeFakeProgram(dir, 'fake-soffice', 'echo boom >&2; exit 3');
    const input = await inputFor('basic-shapes', 3, FOUR_BY_THREE, dir);
    const result = await renderSlideImages(input, { soffice });
    assertUnavailable(result, 'soffice_failed', /^soffice exited with code 3: boom/);
  });
});

test('fewer pages than slides is page_count_mismatch', async () => {
  await withTempDir(async (dir) => {
    const outputDir = join(dir, 'out');
    // The fake soffice writes an (empty) deck.pdf into the folder after --outdir.
    const soffice = await writeFakeProgram(
      dir,
      'fake-soffice',
      'while [ "$#" -gt 0 ]; do if [ "$1" = "--outdir" ]; then : > "$2/deck.pdf"; fi; shift; done',
    );
    // The fake pdftoppm writes only page 1, at the expected size, for the prefix (its last argument).
    const onePage = join(dir, 'page.png');
    await writeFile(onePage, pngHeader(1920, 1440));
    const pdftoppm = await writeFakeProgram(dir, 'fake-pdftoppm', `for last; do :; done; cp "${onePage}" "$last-1.png"`);
    const input = await inputFor('basic-shapes', 3, FOUR_BY_THREE, outputDir);
    const result = await renderSlideImages(input, { soffice, pdftoppm });
    assertUnavailable(result, 'page_count_mismatch', /^1 pages for 3 slides$/);
  });
});

test('an unknown slide size is reported without running anything', async () => {
  await withTempDir(async (outputDir) => {
    const input = await inputFor('basic-shapes', 3, { slideWidthEmu: null, slideHeightEmu: 6858000 }, outputDir);
    const result = await renderSlideImages(input, { soffice: '/nonexistent/soffice' });
    assertUnavailable(result, 'slide_size_unknown', /^the deck has no slide size \(p:sldSz\)$/);
  });
});

test('a program that runs past its timeout is stopped and reported as failed', async () => {
  await withTempDir(async (dir) => {
    const soffice = await writeFakeProgram(dir, 'slow-soffice', 'exec sleep 30');
    const outputDir = join(dir, 'out');
    const input = await inputFor('basic-shapes', 3, FOUR_BY_THREE, outputDir);
    const startedAt = Date.now();
    const result = await renderSlideImages(input, { soffice, sofficeTimeoutMs: 300 });
    const elapsedMs = Date.now() - startedAt;
    assertUnavailable(result, 'soffice_failed', /soffice timed out after 0\.3 s/);
    assert.ok(elapsedMs < 5000, `took ${elapsedMs} ms`);
    assert.deepEqual(await pngFilesUnder(dir), []);
  });
});

// A complete PNG of one solid colour: 8-bit RGB, no filtering, every pixel
// the same. Enough for LibreOffice to draw it, and easy to see if it is drawn.
function solidColourPng(width: number, height: number, rgb: [number, number, number]): Uint8Array {
  // One scanline is a filter byte (0, none) followed by the pixels.
  const scanline = new Uint8Array(1 + width * 3);
  for (let x = 0; x < width; x += 1) {
    scanline.set(rgb, 1 + x * 3);
  }
  const rawPixels = new Uint8Array(scanline.length * height);
  for (let y = 0; y < height; y += 1) {
    rawPixels.set(scanline, y * scanline.length);
  }

  const header = new Uint8Array(13);
  const headerView = new DataView(header.buffer);
  headerView.setUint32(0, width);
  headerView.setUint32(4, height);
  header.set([8, 2, 0, 0, 0], 8); // bit depth 8, colour type 2 (RGB), defaults

  const signature = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const chunks = [
    pngChunk('IHDR', header),
    pngChunk('IDAT', new Uint8Array(deflateSync(rawPixels))),
    pngChunk('IEND', new Uint8Array(0)),
  ];
  return new Uint8Array(Buffer.concat([signature, ...chunks]));
}

// A PNG chunk: length, type, data, then a CRC-32 of type and data.
function pngChunk(type: string, data: Uint8Array): Uint8Array {
  const typeBytes = new TextEncoder().encode(type);
  const chunk = new Uint8Array(12 + data.length);
  const view = new DataView(chunk.buffer);
  view.setUint32(0, data.length);
  chunk.set(typeBytes, 4);
  chunk.set(data, 8);
  view.setUint32(8 + data.length, crc32(Buffer.concat([typeBytes, data])));
  return chunk;
}

// The groups-and-pictures deck with its grouped picture in slide2.xml changed
// from an embedded image to a link to `target` (a file: URL). buildDeck never
// looks inside groups, so only LibreOffice ever sees this link.
async function deckWithGroupedPictureLinkedTo(target: string): Promise<Uint8Array> {
  const IMAGE_RELATIONSHIP = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/image';
  const decode = (data: Uint8Array): string => new TextDecoder().decode(data);
  const deck = await readFixtureDeck('groups-and-pictures');
  return rezipWith(deck, (name, data) => {
    if (name === 'ppt/slides/slide2.xml') {
      const slideXml = decode(data);
      // The first picture in slide2.xml is the one inside the group.
      const linkedXml = slideXml.replace('<a:blip r:embed="rId2"/>', '<a:blip r:link="rIdLinked"/>');
      assert.notEqual(linkedXml, slideXml, 'the grouped picture was not found');
      return linkedXml;
    }
    if (name === 'ppt/slides/_rels/slide2.xml.rels') {
      const linkRelationship = `<Relationship Id="rIdLinked" Type="${IMAGE_RELATIONSHIP}" Target="${target}" TargetMode="External"/>`;
      return decode(data).replace('</Relationships>', `${linkRelationship}</Relationships>`);
    }
    return data;
  });
}

test('a picture linked to a local file is not drawn into the slide picture', async () => {
  await withTempDir(async (dir) => {
    // Deck A links to a real, bright magenta file; deck B is identical except
    // that its link's target does not exist. If LibreOffice followed the link,
    // deck A's picture of that slide would show the magenta square and differ
    // from deck B's.
    const linkedFile = join(dir, 'linked.png');
    await writeFile(linkedFile, solidColourPng(400, 400, [255, 0, 255]));
    const missingFile = join(dir, 'missing.png');
    const deckA = await deckWithGroupedPictureLinkedTo(pathToFileURL(linkedFile).href);
    const deckB = await deckWithGroupedPictureLinkedTo(pathToFileURL(missingFile).href);

    // Every slide picture's sha256, in slide order. (ppt/slides/slide2.xml is
    // listed first in this deck, so the linked picture is on the first slide.)
    const renderAllSlides = async (pptxBytes: Uint8Array, outputName: string): Promise<string[]> => {
      const outputDir = join(dir, outputName);
      const result = await renderSlideImages({ pptxBytes, slideCount: 2, ...FOUR_BY_THREE, outputDir });
      assert.equal(result.status, 'rendered', JSON.stringify(result));
      if (result.status !== 'rendered') {
        return [];
      }
      return result.images.map((image) => image.sha256);
    };
    const picturesWithRealFile = await renderAllSlides(deckA, 'out-a');
    const picturesWithMissingFile = await renderAllSlides(deckB, 'out-b');
    assert.deepEqual(picturesWithRealFile, picturesWithMissingFile, 'the linked local file was drawn into a slide picture');
  });
});

test('a variable in this process is not passed to the programs it starts', async () => {
  await withTempDir(async (dir) => {
    // The fake soffice writes what it sees of SECRET_FOR_TEST (or "unset"), then fails.
    const seenFile = join(dir, 'seen.txt');
    const soffice = await writeFakeProgram(dir, 'fake-soffice', `echo "\${SECRET_FOR_TEST-unset}" > "${seenFile}"; exit 3`);
    const input = await inputFor('basic-shapes', 3, FOUR_BY_THREE, join(dir, 'out'));
    process.env.SECRET_FOR_TEST = 'model-key-stand-in';
    try {
      await renderSlideImages(input, { soffice });
    } finally {
      delete process.env.SECRET_FOR_TEST;
    }
    assert.equal((await readFile(seenFile, 'utf8')).trim(), 'unset');
  });
});

test('the programs get a HOME inside the run\'s work folder, not this process\'s HOME', async () => {
  await withTempDir(async (dir) => {
    // The fake soffice writes the HOME it was given, then fails. The work
    // folder is the one that holds the profile folder passed as -env:UserInstallation.
    const seenFile = join(dir, 'seen-home.txt');
    const profileFile = join(dir, 'seen-profile.txt');
    const soffice = await writeFakeProgram(
      dir,
      'fake-soffice',
      [
        `echo "\${HOME-unset}" > "${seenFile}"`,
        'for arg; do case "$arg" in -env:UserInstallation=file://*)',
        `  echo "\${arg#-env:UserInstallation=file://}" > "${profileFile}";;`,
        'esac; done; exit 3',
      ].join('\n'),
    );
    const input = await inputFor('basic-shapes', 3, FOUR_BY_THREE, join(dir, 'out'));
    const parentHome = process.env.HOME;
    assert.ok(parentHome !== undefined && parentHome !== '', 'this test needs HOME set in the test process');
    await renderSlideImages(input, { soffice });
    const seenHome = (await readFile(seenFile, 'utf8')).trim();
    const profileDir = (await readFile(profileFile, 'utf8')).trim();
    assert.notEqual(seenHome, parentHome);
    assert.equal(join(seenHome, 'profile'), profileDir, 'HOME is not the folder that holds the run\'s profile');
    assert.ok(seenHome.startsWith(tmpdir()), `HOME ${seenHome} is not under the temporary folder`);
  });
});

// Runs `body` with these variables set (undefined: not set), and puts the old values back after.
async function withVariables<T>(variables: Record<string, string | undefined>, body: () => Promise<T>): Promise<T> {
  const names = Object.keys(variables);
  const saved = new Map(names.map((name) => [name, process.env[name]]));
  const setVariable = (name: string, value: string | undefined): void => {
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  };
  names.forEach((name) => setVariable(name, variables[name]));
  try {
    return await body();
  } finally {
    saved.forEach((value, name) => setVariable(name, value));
  }
}

test('the programs find the fonts and font settings of the user', async () => {
  await withTempDir(async (dir) => {
    const home = join(dir, 'home');
    for (const folder of ['.fonts', '.local/share/fonts', '.config/fontconfig']) {
      await mkdir(join(home, folder), { recursive: true });
      await writeFile(join(home, folder, 'marker.txt'), folder);
    }
    const seenFile = join(dir, 'seen.txt');
    const read = 'cat "$HOME/.fonts/marker.txt" "$HOME/.local/share/fonts/marker.txt" "$HOME/.config/fontconfig/marker.txt"';
    const soffice = await writeFakeProgram(dir, 'fake-soffice', `${read} > "${seenFile}"; exit 3`);
    const input = await inputFor('basic-shapes', 3, FOUR_BY_THREE, join(dir, 'out'));
    await withVariables({ HOME: home, XDG_DATA_HOME: undefined, XDG_CONFIG_HOME: undefined }, () => renderSlideImages(input, { soffice }));
    assert.equal(await readFile(seenFile, 'utf8'), '.fonts.local/share/fonts.config/fontconfig');
    // The run's folder held only links, so removing it left the user's own fonts alone.
    assert.equal(await readFile(join(home, '.fonts/marker.txt'), 'utf8'), '.fonts');
  });
});

test('the programs put their temporary files in the run\'s work folder', async () => {
  await withTempDir(async (dir) => {
    const seenFile = join(dir, 'seen.txt');
    const soffice = await writeFakeProgram(dir, 'fake-soffice', `echo "$HOME \${TMPDIR-unset}" > "${seenFile}"; exit 3`);
    const input = await inputFor('basic-shapes', 3, FOUR_BY_THREE, join(dir, 'out'));
    await renderSlideImages(input, { soffice });
    const [seenHome, seenTmpdir] = (await readFile(seenFile, 'utf8')).trim().split(' ');
    assert.equal(seenTmpdir, seenHome);
  });
});

// LibreOffice makes no PDF when its TMPDIR is a relative path.
test('a relative TMPDIR reaches the programs as a full path', async () => {
  await withTempDir(async (dir) => {
    const seenFile = join(dir, 'seen.txt');
    const soffice = await writeFakeProgram(dir, 'fake-soffice', `echo "$TMPDIR" > "${seenFile}"; exit 3`);
    const input = await inputFor('basic-shapes', 3, FOUR_BY_THREE, join(dir, 'out'));
    await withVariables({ TMPDIR: relative(process.cwd(), dir) }, () => renderSlideImages(input, { soffice }));
    const seenTmpdir = (await readFile(seenFile, 'utf8')).trim();
    assert.ok(seenTmpdir.startsWith(join(dir, 'briefrender-slides-')), seenTmpdir);
  });
});

// In some containers HOME is unset and the user id has no entry in /etc/passwd; homedir() then throws.
test('a user with no home folder still gets slide pictures', async () => {
  const noHome = Object.assign(new Error('uv_os_homedir returned ENOENT'), { code: 'ERR_SYSTEM_ERROR', syscall: 'uv_os_homedir' });
  const mockedHomedir = mock.method(os, 'homedir', () => {
    throw noHome;
  });
  // Makes the change visible to modules that import { homedir } by name.
  syncBuiltinESMExports();
  try {
    await withTempDir(async (outputDir) => {
      const result = await renderSlideImages(await inputFor('basic-shapes', 3, FOUR_BY_THREE, outputDir));
      assert.equal(result.status, 'rendered', JSON.stringify(result));
    });
    assert.equal(mockedHomedir.mock.callCount(), 1);
  } finally {
    mockedHomedir.mock.restore();
    syncBuiltinESMExports();
  }
});

test('the LibreOffice settings for the run turn macros off', async () => {
  await withTempDir(async (dir) => {
    // The fake soffice copies the settings file out of the run's profile
    // (given as -env:UserInstallation=file://<folder>) before the folder is removed.
    const copiedSettings = join(dir, 'settings.xcu');
    const soffice = await writeFakeProgram(
      dir,
      'fake-soffice',
      [
        'for arg; do case "$arg" in -env:UserInstallation=file://*)',
        `  cp "\${arg#-env:UserInstallation=file://}/user/registrymodifications.xcu" "${copiedSettings}";;`,
        'esac; done; exit 3',
      ].join('\n'),
    );
    const input = await inputFor('basic-shapes', 3, FOUR_BY_THREE, join(dir, 'out'));
    await renderSlideImages(input, { soffice });
    const settings = await readFile(copiedSettings, 'utf8');
    const scriptingPath = 'oor:path="/org.openoffice.Office.Common/Security/Scripting"';
    assert.match(settings, new RegExp(`${scriptingPath}><prop oor:name="MacroSecurityLevel" oor:op="fuse"><value>3</value>`));
    assert.match(settings, new RegExp(`${scriptingPath}><prop oor:name="DisableMacrosExecution" oor:op="fuse"><value>true</value>`));
    assert.match(settings, /oor:name="BlockUntrustedRefererLinks" oor:op="fuse"><value>true<\/value>/);
  });
});

test('a page of the wrong pixel size is image_size_mismatch and nothing is stored', async () => {
  await withTempDir(async (dir) => {
    const outputDir = join(dir, 'out');
    const soffice = await writeFakeProgram(
      dir,
      'fake-soffice',
      'while [ "$#" -gt 0 ]; do if [ "$1" = "--outdir" ]; then : > "$2/deck.pdf"; fi; shift; done',
    );
    // Three pages, one pixel narrower than the 1920x1440 expected for 4:3.
    const narrowPage = join(dir, 'narrow.png');
    await writeFile(narrowPage, pngHeader(1919, 1440));
    const pdftoppm = await writeFakeProgram(
      dir,
      'fake-pdftoppm',
      `for last; do :; done; for page in 1 2 3; do cp "${narrowPage}" "$last-$page.png"; done`,
    );
    const input = await inputFor('basic-shapes', 3, FOUR_BY_THREE, outputDir);
    const result = await renderSlideImages(input, { soffice, pdftoppm });
    assertUnavailable(result, 'image_size_mismatch', /^slide 1 is 1919x1440, expected 1920x1440$/);
    assert.deepEqual(await pngFilesUnder(dir), ['narrow.png']);
  });
});
