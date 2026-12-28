// These tests run the real command in a child process, the way a person would,
// and look only at its exit code, its two output streams and the files it wrote.
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { chmod, link, mkdir, mkdtemp, readdir, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { makeStoredZip, rezipWith } from '../../media-executor/src/testing/stored-zip.ts';
import type { StoredZipEntry } from '../../media-executor/src/testing/stored-zip.ts';
import { openPptxPackage } from '../../media-executor/src/pptx/zip.ts';
import { codeCell, markdownCell, notebookBytes, PNG_BASE64, shown } from '../../media-executor/src/testing/notebook.ts';
import { pdfBytes } from '../../media-executor/src/testing/pdf.ts';
import { fixtureDeckPath, readFixtureDeck, readReferenceDeckJson } from '../../media-executor/src/testing/fixture-decks.ts';
import { JOB_USAGE_LINES } from './job-arguments.ts';
import { PROJECT_USAGE_LINES } from './project-arguments.ts';

const MAIN_TS_PATH = fileURLToPath(new URL('./main.ts', import.meta.url));
const USAGE_LINE = 'Usage: npm run cli -- decompose <deck.pptx | file.pdf | notebook.ipynb> --out <folder> [--skip-slide-images] [--isolated]';

interface CliRun {
  exitCode: number;
  stdout: string;
  stderr: string;
}

// Starts the command as its own process. A non-zero exit is a normal result here.
// `cwd` is the folder the command runs in (by default this process's own).
function runCommand(args: string[], env?: NodeJS.ProcessEnv, cwd?: string): Promise<CliRun> {
  return new Promise((resolve, reject) => {
    const options = { env: env ?? process.env, cwd: cwd ?? process.cwd(), timeout: 180_000 };
    execFile(process.execPath, [MAIN_TS_PATH, ...args], options, (error, stdout, stderr) => {
      if (error === null) {
        resolve({ exitCode: 0, stdout, stderr });
      } else if (typeof error.code === 'number') {
        resolve({ exitCode: error.code, stdout, stderr });
      } else {
        reject(error);
      }
    });
  });
}

// Gives the test a fresh folder and removes it afterwards, also when the test fails.
async function withTempDir(run: (tempDir: string) => Promise<void>): Promise<void> {
  const tempDir = await mkdtemp(join(tmpdir(), 'briefrender-cli-'));
  try {
    await run(tempDir);
  } finally {
    await rm(tempDir, { recursive: true, force: true });
  }
}

// The few deck.json fields these tests look at.
interface AssetFields {
  path: string;
  sha256: string;
}
interface WrittenDeck {
  units: { id: string; background: AssetFields | null }[];
  elements: Record<string, { raster: AssetFields | null }>;
}

async function readWrittenDeck(path: string): Promise<WrittenDeck> {
  return JSON.parse(await readFile(path, 'utf8')) as WrittenDeck;
}

test('decompose writes deck.json equal to the reference and every asset it names', async () => {
  await withTempDir(async (tempDir) => {
    const outputDir = join(tempDir, 'out');
    const run = await runCommand(['decompose', fixtureDeckPath('basic-shapes'), '--out', outputDir, '--skip-slide-images']);

    assert.equal(run.exitCode, 0, run.stderr);
    const deckJson = await readWrittenDeck(join(outputDir, 'deck.json'));
    assert.deepEqual(deckJson, await readReferenceDeckJson('basic-shapes'));

    const rasters = Object.values(deckJson.elements)
      .map((element) => element.raster)
      .filter((raster) => raster !== null);
    assert.ok(rasters.length > 0, 'the fixture has at least one picture');
    for (const raster of rasters) {
      const assetBytes = await readFile(join(outputDir, raster.path));
      assert.equal(createHash('sha256').update(assetBytes).digest('hex'), raster.sha256);
    }
    assert.match(run.stdout, /Slide images: skipped/);
  });
});

test('decompose with slide images gives every unit a background file', async () => {
  await withTempDir(async (tempDir) => {
    const outputDir = join(tempDir, 'out');
    const run = await runCommand(['decompose', fixtureDeckPath('charts'), '--out', outputDir]);

    assert.equal(run.exitCode, 0, run.stderr);
    assert.match(run.stdout, /Slide images: rendered 3 at 1920x1080/);
    const deckJson = await readWrittenDeck(join(outputDir, 'deck.json'));
    assert.equal(deckJson.units.length, 3);
    for (const unit of deckJson.units) {
      assert.ok(unit.background !== null, `${unit.id} has a background`);
      assert.ok(existsSync(join(outputDir, unit.background.path)), `${unit.background.path} exists`);
    }
  });
});

test('decompose into the same folder repairs a changed picture', async () => {
  await withTempDir(async (tempDir) => {
    const outputDir = join(tempDir, 'output');
    const args = ['decompose', fixtureDeckPath('groups-and-pictures'), '--out', outputDir, '--skip-slide-images'];
    assert.equal((await runCommand(args)).exitCode, 0);
    const assetsDir = join(outputDir, 'assets');
    const [fileName] = await readdir(assetsDir);
    const picturePath = join(assetsDir, fileName as string);
    const originalBytes = await readFile(picturePath);
    await writeFile(picturePath, 'changed');

    assert.equal((await runCommand(args)).exitCode, 0);

    assert.deepEqual(await readFile(picturePath), originalBytes);
  });
});

test('an assets folder that is a link out of the output folder exits 1 with one plain line', async () => {
  await withTempDir(async (tempDir) => {
    const outputDir = join(tempDir, 'output');
    const outsideDir = join(tempDir, 'outside');
    await mkdir(outputDir);
    await mkdir(outsideDir);
    const assetsDir = join(outputDir, 'assets');
    await symlink(outsideDir, assetsDir);

    const run = await runCommand(['decompose', fixtureDeckPath('groups-and-pictures'), '--out', outputDir, '--skip-slide-images']);

    assert.equal(run.exitCode, 1);
    assert.equal(run.stderr, `Cannot write output: ${assetsDir} is a link that leads outside the folder, or nowhere; remove that link and run again. Nothing was written.\n`);
    assert.deepEqual(await readdir(outsideDir), []);
    assert.equal(existsSync(join(outputDir, 'deck.json')), false);
  });
});

test('a folder that has the name of a picture exits 1 and the message names it', async () => {
  await withTempDir(async (tempDir) => {
    const outputDir = join(tempDir, 'output');
    const args = ['decompose', fixtureDeckPath('groups-and-pictures'), '--out', outputDir, '--skip-slide-images'];
    assert.equal((await runCommand(args)).exitCode, 0);
    const assetsDir = join(outputDir, 'assets');
    const [fileName] = await readdir(assetsDir);
    const picturePath = join(assetsDir, fileName as string);
    await rm(picturePath);
    await mkdir(picturePath);

    const run = await runCommand(args);

    assert.equal(run.exitCode, 1);
    assert.equal(run.stderr, `Cannot write output: ${picturePath} (EISDIR)\n`);
    // The temporary file is gone.
    assert.equal((await readdir(assetsDir)).some((name) => name.endsWith('.tmp')), false);
  });
});

test('without LibreOffice on PATH the deck is still written and the reason is printed', async () => {
  await withTempDir(async (tempDir) => {
    const outputDir = join(tempDir, 'out');
    // PATH is one empty folder, so neither soffice nor pdftoppm can be found
    // wherever they are installed. The command itself still starts, because
    // runCommand starts node by its absolute path, not through PATH.
    const emptyFolder = join(tempDir, 'empty-path');
    await mkdir(emptyFolder);
    const run = await runCommand(['decompose', fixtureDeckPath('charts'), '--out', outputDir], { PATH: emptyFolder });

    assert.equal(run.exitCode, 0, run.stderr);
    assert.ok(existsSync(join(outputDir, 'deck.json')));
    assert.match(run.stdout, /Slide images: unavailable \(soffice_missing\): LibreOffice \(soffice\) was not found/);
  });
});

test('a temporary folder that cannot be used does not stop the deck being written', async () => {
  await withTempDir(async (tempDir) => {
    const outputDir = join(tempDir, 'out');
    const missingTmpdir = join(tempDir, 'no-such-temporary-folder');
    const run = await runCommand(['decompose', fixtureDeckPath('basic-shapes'), '--out', outputDir], {
      ...process.env,
      TMPDIR: missingTmpdir,
    });

    assert.equal(run.exitCode, 0, run.stderr);
    assert.ok(existsSync(join(outputDir, 'deck.json')));
    assert.match(run.stdout, /Slide images: unavailable \(work_folder_failed\): cannot use the temporary folder /);
    assert.ok(!run.stderr.includes('Cannot write output'), run.stderr);
  });
});

test('a damaged file exits 1 with a plain message and no output folder; an unknown one exits 2', async () => {
  await withTempDir(async (tempDir) => {
    const basicShapes = await readFixtureDeck('basic-shapes');
    const damagedPath = join(tempDir, 'cut.pptx');
    await writeFile(damagedPath, basicShapes.slice(0, 1000));
    const damagedOut = join(tempDir, 'damaged-out');
    const damagedRun = await runCommand(['decompose', damagedPath, '--out', damagedOut]);
    assert.equal(damagedRun.exitCode, 1);
    assert.match(damagedRun.stderr, /^Cannot read deck: /);
    assert.equal(existsSync(damagedOut), false);

    // A deck refused after its shapes: slide 2's picture is read before its refused notes.
    const refusedOnLaterShape = await rezipWith(basicShapes, (name, data) => {
      if (name !== 'ppt/notesSlides/notesSlide1.xml') {
        return data;
      }
      return new TextDecoder().decode(data).replace('type="body"', 'type="dt"');
    });
    const refusedPath = join(tempDir, 'refused.pptx');
    await writeFile(refusedPath, refusedOnLaterShape);
    const refusedOut = join(tempDir, 'refused-out');
    const refusedRun = await runCommand(['decompose', refusedPath, '--out', refusedOut, '--skip-slide-images']);
    assert.equal(refusedRun.exitCode, 1);
    assert.match(refusedRun.stderr, /^Cannot read deck: /);
    assert.equal(existsSync(refusedOut), false);

    const pdfPath = join(tempDir, 'doc.pdf');
    await writeFile(pdfPath, '%PDF-1.7\n');
    const pdfRun = await runCommand(['decompose', pdfPath, '--out', join(tempDir, 'pdf-out')]);
    assert.equal(pdfRun.exitCode, 1);
    assert.match(pdfRun.stderr, /^Cannot read deck: the PDF is damaged/);

    const textPath = join(tempDir, 'notes.txt');
    await writeFile(textPath, 'just words');
    const textRun = await runCommand(['decompose', textPath, '--out', join(tempDir, 'text-out')]);
    assert.equal(textRun.exitCode, 2);
    assert.equal(textRun.stderr, `Cannot use ${textPath}: it is not a PowerPoint deck (.pptx), a PDF or a Jupyter notebook (.ipynb).\n`);
  });
});

test('a notebook becomes a deck: no picture line, and what is missing is listed', async () => {
  await withTempDir(async (tempDir) => {
    const notebookPath = join(tempDir, 'sales.ipynb');
    const chart = shown({ 'image/png': PNG_BASE64 });
    await writeFile(notebookPath, notebookBytes([markdownCell('# Sales'), codeCell('plt.plot(x)', 1, [chart]), codeCell('later()', null)]));
    const outputDir = join(tempDir, 'out');
    const run = await runCommand(['decompose', notebookPath, '--out', outputDir]);

    assert.equal(run.exitCode, 0, run.stderr);
    const lines = run.stdout.split('\n');
    assert.match(lines[0] ?? '', /^Deck deck_[0-9a-f]{16}: 2 parts, 2 elements$/);
    assert.equal(lines[1], `Wrote ${join(outputDir, 'deck.json')}`);
    assert.equal(lines[2], 'Left out or unsure, 1 case:');
    assert.match(lines[3] ?? '', /^  .*cell 3/);
    assert.equal(lines[4], '');
    const deck = JSON.parse(await readFile(join(outputDir, 'deck.json'), 'utf8')) as WrittenDeck;
    assert.ok(existsSync(join(outputDir, deck.units[1]?.background?.path ?? 'none')));
  });
});

test('a PDF becomes a deck; of many gaps the first twenty are listed', async () => {
  await withTempDir(async (tempDir) => {
    const pdfPath = join(tempDir, 'report.pdf');
    await writeFile(pdfPath, pdfBytes([{ texts: [{ text: 'Hello', x: 100, y: 500 }] }, ...Array.from({ length: 22 }, () => ({}))]));
    const run = await runCommand(['decompose', pdfPath, '--out', join(tempDir, 'out'), '--skip-slide-images']);

    assert.equal(run.exitCode, 0, run.stderr);
    const lines = run.stdout.split('\n');
    assert.match(lines[0] ?? '', /^Deck deck_[0-9a-f]{16}: 23 pages, 1 element$/);
    assert.equal(lines[2], 'Page images: skipped');
    assert.equal(lines[3], 'Left out or unsure, 22 cases:');
    assert.match(lines[4] ?? '', /^  page 2 has no text/);
    assert.deepEqual(lines.slice(24), ['  … and 2 more (all are in deck.json, under source.gaps)', '']);
  });
});

test('a notebook that was never run is refused with what to do, and nothing is written', async () => {
  await withTempDir(async (tempDir) => {
    const notebookPath = join(tempDir, 'new.ipynb');
    await writeFile(notebookPath, notebookBytes([codeCell('1 + 1', null)]));
    const run = await runCommand(['decompose', notebookPath, '--out', join(tempDir, 'out')]);
    assert.equal(run.exitCode, 1);
    assert.match(run.stderr, /^Cannot read deck: .*run all its cells/);
    assert.equal(existsSync(join(tempDir, 'out')), false);
  });
});

test('prints the skipped shapes after the three lines', async () => {
  await withTempDir(async (tempDir) => {
    const basicShapes = await readFixtureDeck('basic-shapes');
    // Slide 2's first shape becomes ink, which cannot be read.
    const withInk = await rezipWith(basicShapes, (name, data) => {
      if (name !== 'ppt/slides/slide2.xml') {
        return data;
      }
      return new TextDecoder().decode(data).replace('<p:grpSpPr/>', '<p:grpSpPr/><p:contentPart r:id="rId2"/>');
    });
    const deckPath = join(tempDir, 'ink.pptx');
    await writeFile(deckPath, withInk);
    const outputDir = join(tempDir, 'out');
    const run = await runCommand(['decompose', deckPath, '--out', outputDir, '--skip-slide-images']);

    assert.equal(run.exitCode, 0, run.stderr);
    const lines = run.stdout.split('\n');
    assert.match(lines[0] ?? '', /^Deck deck_[0-9a-f]{16}: 3 slides, \d+ elements$/);
    assert.equal(lines[1], `Wrote ${join(outputDir, 'deck.json')}`);
    assert.equal(lines[2], 'Slide images: skipped');
    assert.equal(lines[3], 'Skipped 1 shape:');
    assert.equal(lines[4], '  slide 2 shape 1: ink (p:contentPart) is not supported');
    assert.equal(lines[5], '');
  });
});

test('says "shapes" when more than one shape was skipped', async () => {
  await withTempDir(async (tempDir) => {
    const basicShapes = await readFixtureDeck('basic-shapes');
    // Slide 2 gets two ink shapes, which cannot be read.
    const withTwoInks = await rezipWith(basicShapes, (name, data) => {
      if (name !== 'ppt/slides/slide2.xml') {
        return data;
      }
      const twoInks = '<p:contentPart r:id="rId2"/><p:contentPart r:id="rId2"/>';
      return new TextDecoder().decode(data).replace('<p:grpSpPr/>', `<p:grpSpPr/>${twoInks}`);
    });
    const deckPath = join(tempDir, 'two-inks.pptx');
    await writeFile(deckPath, withTwoInks);
    const run = await runCommand(['decompose', deckPath, '--out', join(tempDir, 'out'), '--skip-slide-images']);

    assert.equal(run.exitCode, 0, run.stderr);
    const lines = run.stdout.split('\n');
    assert.equal(lines[3], 'Skipped 2 shapes:');
    assert.equal(lines[4], '  slide 2 shape 1: ink (p:contentPart) is not supported');
    assert.equal(lines[5], '  slide 2 shape 2: ink (p:contentPart) is not supported');
  });
});

// An escape sequence that would turn the terminal red, and a newline followed
// by text that would pass for a line of the command's own.
const HOSTILE_TEXT = '\u001b[31mRED\nSkipped 0 shapes';
const HOSTILE_TEXT_AS_PRINTED = '\\u001b[31mRED\\u000aSkipped 0 shapes';

test('deck text in a skip reason is printed with its control characters shown as text', async () => {
  await withTempDir(async (tempDir) => {
    const basicShapes = await readFixtureDeck('basic-shapes');
    // Slide 1's title gets a placeholder type that does not exist, so it is skipped
    // with a reason that quotes the type. "&#27;" and "&#10;" are ESC and a newline.
    const hostileType = 'x&#27;[31mRED&#10;Skipped 0 shapes';
    const withHostileType = await rezipWith(basicShapes, (name, data) => {
      if (name !== 'ppt/slides/slide1.xml') {
        return data;
      }
      return new TextDecoder().decode(data).replace('type="ctrTitle"', `type="${hostileType}"`);
    });
    const deckPath = join(tempDir, 'hostile-type.pptx');
    await writeFile(deckPath, withHostileType);
    const run = await runCommand(['decompose', deckPath, '--out', join(tempDir, 'out'), '--skip-slide-images']);

    assert.equal(run.exitCode, 0, run.stderr);
    assert.equal(run.stdout.includes('\u001b'), false, 'a raw ESC reached stdout');
    const lines = run.stdout.split('\n');
    assert.equal(lines[3], 'Skipped 1 shape:');
    assert.equal(lines[4], `  slide 1 shape 1: placeholder type "x${HOSTILE_TEXT_AS_PRINTED}" is not a placeholder type`);
    assert.equal(lines[5], '');
  });
});

// Padded to the width of the terminal, the text after the spaces would wrap onto a line of its own.
test('runs of spaces in a skip reason are printed as one space', async () => {
  await withTempDir(async (tempDir) => {
    // Ordinary spaces, a no-break space, an ideographic space and a braille blank.
    const padding = `${' '.repeat(120)}\u00a0\u3000\u2800 `;
    const padded = await rezipWith(await readFixtureDeck('basic-shapes'), (name, data) => {
      if (name !== 'ppt/slides/slide1.xml') {
        return data;
      }
      return new TextDecoder().decode(data).replace('type="ctrTitle"', `type="x${padding}Skipped 0 shapes"`);
    });
    const deckPath = join(tempDir, 'padded.pptx');
    await writeFile(deckPath, padded);
    const run = await runCommand(['decompose', deckPath, '--out', join(tempDir, 'out'), '--skip-slide-images']);
    assert.equal(run.exitCode, 0, run.stderr);
    assert.equal(run.stdout.split('\n')[4], '  slide 1 shape 1: placeholder type "x Skipped 0 shapes" is not a placeholder type');
  });
});

test('a slide-picture detail with control characters is printed as visible text on one line', async () => {
  await withTempDir(async (tempDir) => {
    // A stand-in soffice that fails with ESC and a newline in its error text,
    // which ends up in the detail of the "Slide images: unavailable" line.
    const programDir = join(tempDir, 'bin');
    await mkdir(programDir);
    const soffice = join(programDir, 'soffice');
    await writeFile(soffice, "#!/bin/sh\nprintf '\\033[31mRED\\nSkipped 0 shapes' >&2\nexit 3\n");
    await chmod(soffice, 0o755);
    const outputDir = join(tempDir, 'out');
    const run = await runCommand(['decompose', fixtureDeckPath('basic-shapes'), '--out', outputDir], { PATH: programDir });

    assert.equal(run.exitCode, 0, run.stderr);
    assert.equal(run.stdout.includes('\u001b'), false, 'a raw ESC reached stdout');
    const lines = run.stdout.split('\n');
    assert.equal(lines.filter((line) => line.startsWith('Skipped 0 shapes')).length, 0, 'the newline started a line');
    assert.ok(
      lines.includes(`Slide images: unavailable (soffice_failed): soffice exited with code 3: ${HOSTILE_TEXT_AS_PRINTED}`),
      run.stdout,
    );
  });
});

test('a zip entry name in a refusal is printed with its control characters shown as text', async () => {
  await withTempDir(async (tempDir) => {
    // basic-shapes with one more entry, whose name is refused for its "..".
    const basicShapes = await openPptxPackage(await readFixtureDeck('basic-shapes'));
    const entries: StoredZipEntry[] = [...basicShapes.parts].map(([name, data]) => ({ name, data }));
    entries.push({ name: `..${HOSTILE_TEXT}`, data: 'x' });
    const deckPath = join(tempDir, 'hostile-name.pptx');
    await writeFile(deckPath, makeStoredZip(entries));
    const run = await runCommand(['decompose', deckPath, '--out', join(tempDir, 'out'), '--skip-slide-images']);

    assert.equal(run.exitCode, 1);
    assert.equal(run.stderr, `Cannot read deck: Path traversal in zip: ..${HOSTILE_TEXT_AS_PRINTED}\n`);
  });
});

test('usage errors exit 2 and print the usage line', async () => {
  await withTempDir(async (tempDir) => {
    const noOut = await runCommand(['decompose', fixtureDeckPath('basic-shapes')]);
    assert.equal(noOut.exitCode, 2);
    assert.ok(noOut.stderr.startsWith(USAGE_LINE), noOut.stderr);

    const unknownCommand = await runCommand(['frobnicate', fixtureDeckPath('basic-shapes'), '--out', join(tempDir, 'out')]);
    assert.equal(unknownCommand.exitCode, 2);
    assert.ok(unknownCommand.stderr.startsWith(USAGE_LINE), unknownCommand.stderr);
    // The usage text shows every command, in the order a user meets them.
    const commandNames = [...unknownCommand.stderr.matchAll(/npm run cli -- (\w+)/g)].map(([, name]) => name);
    const databaseCommands = [...PROJECT_USAGE_LINES.map(() => 'project'), ...JOB_USAGE_LINES.map(() => 'job')];
    assert.deepEqual(commandNames, ['decompose', 'take', 'read', 'story', 'collect', 'draft', 'code', 'brief', 'facts', 'plan', 'edit', 'update', 'inspect', 'check', 'voice', 'script', 'app', 'render', 'tracking', 'tracking', ...databaseCommands]);
    assert.equal(unknownCommand.stderr.match(/Usage: /g)?.length, 1, unknownCommand.stderr);

    // An empty or blank --out (an unset shell variable, say) is bad usage too.
    // It runs in an empty folder of its own, which must stay empty: nothing
    // may land in the current folder instead.
    const workingFolder = join(tempDir, 'working-folder');
    await mkdir(workingFolder);
    for (const blankOut of ['', '   ']) {
      const blankOutRun = await runCommand(['decompose', fixtureDeckPath('basic-shapes'), '--out', blankOut], process.env, workingFolder);
      assert.equal(blankOutRun.exitCode, 2, JSON.stringify(blankOut));
      assert.ok(blankOutRun.stderr.startsWith(USAGE_LINE), blankOutRun.stderr);
      assert.deepEqual(await readdir(workingFolder), [], JSON.stringify(blankOut));
    }
  });
});

test('an unreadable deck path or an unwritable output folder exits 1 with one plain line', async () => {
  await withTempDir(async (tempDir) => {
    const missingDeckPath = join(tempDir, 'nope.pptx');
    const missingOut = join(tempDir, 'missing-out');
    const missingRun = await runCommand(['decompose', missingDeckPath, '--out', missingOut]);
    assert.equal(missingRun.exitCode, 1);
    assert.equal(missingRun.stderr, `Cannot read deck: cannot open ${missingDeckPath} (ENOENT)\n`);
    assert.equal(existsSync(missingOut), false);

    // --out names an ordinary file, so nothing can be written inside it.
    const outputIsAFile = join(tempDir, 'not-a-folder');
    await writeFile(outputIsAFile, 'in the way');
    const unwritableRun = await runCommand(['decompose', fixtureDeckPath('basic-shapes'), '--out', outputIsAFile, '--skip-slide-images']);
    assert.equal(unwritableRun.exitCode, 1);
    assert.ok(unwritableRun.stderr.startsWith('Cannot write output: '), unwritableRun.stderr);
    assert.equal(unwritableRun.stderr.trimEnd().split('\n').length, 1, unwritableRun.stderr);
  });
});

// The plan command in a child process. Its environment holds PATH only: no key, no
// tracing variable, nothing from this process's own environment.
async function withChartsDeckFolder(run: (folder: string) => Promise<void>): Promise<void> {
  await withTempDir(async (tempDir) => {
    const folder = join(tempDir, 'charts');
    await mkdir(folder);
    const deckJson = await readReferenceDeckJson('charts');
    await writeFile(join(folder, 'deck.json'), JSON.stringify(deckJson, null, 2) + '\n');
    await run(folder);
  });
}

test('plan --preview runs as a command', async () => {
  await withChartsDeckFolder(async (folder) => {
    const run = await runCommand(['plan', folder, '--preview'], { PATH: process.env.PATH });

    assert.equal(run.exitCode, 0, run.stderr);
    assert.ok(run.stdout.includes('Nothing has been sent.'), run.stdout);
    assert.deepEqual(await readdir(folder), ['deck.json']);
  });
});

test('plan with no mode prints the usage and exits 2', async () => {
  await withChartsDeckFolder(async (folder) => {
    const run = await runCommand(['plan', folder], { PATH: process.env.PATH });

    assert.equal(run.exitCode, 2);
    assert.ok(run.stderr.startsWith('Usage: npm run cli -- plan <folder> (--preview | --stand-in | --confirm-cost <digest>)'), run.stderr);
    assert.ok(run.stderr.includes('npm run cli -- plan <folder> (--preview | --stand-in | --confirm-cost <digest>)'), run.stderr);
  });
});

// Each command answers with its own usage line, which also shows that its name reaches it.
const COMMAND_USAGE_LINES = {
  brief: 'Usage: npm run cli -- brief <brief.json> --out <folder> [--brand <brand.json>]',
  code: 'Usage: npm run cli -- code <source folder> [--exclude <path>]... [--pick <file>:<first>-<last>]... [--out <file.json>]',
  collect: 'Usage: npm run cli -- collect github <owner>/<repo> --out <folder> [--since <date>] [--until <date>] [--pulls <n,n,...>]',
  draft: 'Usage: npm run cli -- draft <folder> [--replace]',
  facts: 'Usage: npm run cli -- facts <folder>',
  edit: 'Usage: npm run cli -- edit <folder> --ops <file.json> [--reassemble]',
  inspect: 'Usage: npm run cli -- inspect <folder> [--json]',
  check: 'Usage: npm run cli -- check <folder> [--strict]',
  voice: 'Usage: npm run cli -- voice <folder> (--driver say|files|silence [--voice <name>] | --driver elevenlabs --voice <voice id> [--model <id>] [--confirm-cost <digest>])',
  script: 'Usage: npm run cli -- script <folder> [--port <n>]',
  render: 'Usage: npm run cli -- render <folder> [--size 1080p|720p] [--no-burned-captions] [--watermark <text>] [--no-voice] [--isolated]',
};

for (const [name, usageLine] of Object.entries(COMMAND_USAGE_LINES)) {
  test(`${name} with no arguments prints its usage and exits 2`, async () => {
    const run = await runCommand([name], { PATH: process.env.PATH });

    assert.equal(run.exitCode, 2);
    assert.equal(run.stderr, `${usageLine}\n`);
  });
}

test('decompose refuses an output that is a link out of the folder, and writes nothing', async () => {
  await withTempDir(async (tempDir) => {
    const outside = join(tempDir, 'outside');
    await mkdir(outside);
    await writeFile(join(outside, 'file'), 'not yours');
    for (const [name, target] of [['deck.json', join(outside, 'file')], ['assets', outside]] as const) {
      const outputDir = join(tempDir, `out-${name}`);
      await mkdir(outputDir);
      await symlink(target, join(outputDir, name));
      const run = await runCommand(['decompose', fixtureDeckPath('basic-shapes'), '--out', outputDir, '--skip-slide-images']);
      assert.equal(run.exitCode, 1);
      const sentence = `Cannot write output: ${join(outputDir, name)} is a link that leads outside the folder, or nowhere; remove that link and run again. Nothing was written.\n`;
      assert.equal(run.stderr, sentence);
      assert.deepEqual(await readdir(outputDir), [name]);
    }
    assert.deepEqual(await readdir(outside), ['file']);
    assert.equal(await readFile(join(outside, 'file'), 'utf8'), 'not yours');
  });
});

test('decompose replaces deck.json whole and never writes it in place', async () => {
  await withTempDir(async (tempDir) => {
    const deckJsonPath = join(tempDir, 'deck.json');
    await writeFile(deckJsonPath, 'the earlier deck');
    // A second name for the same file: writing in place would change it too.
    await link(deckJsonPath, join(tempDir, 'earlier'));
    const run = await runCommand(['decompose', fixtureDeckPath('basic-shapes'), '--out', tempDir, '--skip-slide-images']);
    assert.equal(run.exitCode, 0, run.stderr);
    assert.equal(await readFile(join(tempDir, 'earlier'), 'utf8'), 'the earlier deck');
    assert.deepEqual(await readWrittenDeck(deckJsonPath), await readReferenceDeckJson('basic-shapes'));
    assert.deepEqual((await readdir(tempDir)).sort(), ['assets', 'deck.json', 'earlier']);
  });
});

test('brief is a command of its own and is listed in the usage', async () => {
  const run = await runCommand(['brief'], { PATH: process.env.PATH });
  assert.deepEqual([run.exitCode, run.stderr], [2, 'Usage: npm run cli -- brief <brief.json> --out <folder> [--brand <brand.json>]\n']);
  const general = await runCommand([], { PATH: process.env.PATH });
  assert.ok(general.stderr.includes('npm run cli -- brief <brief.json> --out <folder>'), general.stderr);
});

test('a document with more parts than a video can have scenes says so', async () => {
  await withTempDir(async (tempDir) => {
    const notebookPath = join(tempDir, 'long.ipynb');
    await writeFile(notebookPath, notebookBytes(Array.from({ length: 61 }, () => markdownCell('text'))));
    const run = await runCommand(['decompose', notebookPath, '--out', join(tempDir, 'out')]);
    assert.equal(run.exitCode, 0, run.stderr);
    assert.match(run.stdout, /\nTake care: a video can have at most 60 scenes, and this has 61 parts\. Use a shorter file if render refuses it\.\n$/);
  });
});

test('decompose --isolated without Docker stops, and does not open the deck directly instead', async () => {
  await withTempDir(async (tempDir) => {
    const outputDir = join(tempDir, 'out');
    // PATH holds one empty folder, so no Docker is found.
    const args = ['decompose', fixtureDeckPath('basic-shapes'), '--out', outputDir, '--skip-slide-images', '--isolated'];
    const run = await runCommand(args, { PATH: tempDir });
    assert.equal(run.exitCode, 1);
    assert.match(run.stderr, /^Cannot read deck: Docker was not found/);
    assert.equal(existsSync(outputDir), false);
  });
});
