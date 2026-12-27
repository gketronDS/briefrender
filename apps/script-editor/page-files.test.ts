// The files of the page, and that the browser finds everything they import.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import ts from 'typescript';
import { fontAddress, loadPageFiles } from './page-files.ts';

const files = await loadPageFiles('token');
const scripts = [...files].filter(([, file]) => file.contentType.startsWith('text/javascript'));

// As the browser reads them: an `import type` is gone from the served text. `../` stops at the root.
function runTimeImports(address: string, source: string): string[] {
  return ts.preProcessFile(source).importedFiles.map(({ fileName }) => {
    assert.match(fileName, /^\.{1,2}\//, `${address} imports ${fileName}, which no browser can load`);
    return new URL(fileName, `http://editor${address}`).pathname;
  });
}

test('every script the page can load finds everything it imports', () => {
  const addresses = new Set(scripts.map(([address]) => address));
  assert.ok(addresses.has('/page/main.ts'));
  for (const [address, file] of scripts) {
    for (const imported of runTimeImports(address, String(file.content))) {
      assert.ok(addresses.has(imported), `${address} imports ${imported}, which is not served`);
    }
  }
});

test('the code that places everything in a frame is served as it is in the repository', () => {
  for (const name of ['frame-at', 'camera', 'frame-time', 'frame-pixels']) {
    assert.ok(files.has(`/packages/render/src/${name}.ts`), name);
  }
});

test('the fonts of the slides and of the captions are served', () => {
  for (const name of ['Inter-SemiBold.otf', 'LiberationSans-Regular.ttf', 'Carlito-Bold.ttf']) {
    assert.match(files.get(fontAddress(name))?.contentType ?? '', /^font\//, name);
  }
});
