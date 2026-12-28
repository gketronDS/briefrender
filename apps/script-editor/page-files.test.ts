// The files of the page, and that the browser finds everything they import.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import ts from 'typescript';
import { fontAddress, loadEditorHtml, loadPageFiles } from './page-files.ts';

const files = await loadPageFiles();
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

test('every style, script and font that the page and its styles name is served', async () => {
  const html = String((await loadEditorHtml('token', ''))(null).content);
  const styles = [...files].filter(([, file]) => file.contentType.startsWith('text/css')).map(([, file]) => String(file.content));
  const inPage = [...html.matchAll(/(?:href|src)="([^"]+)"/g)];
  const inStyles = styles.flatMap((style) => [...style.matchAll(/url\('([^']+)'\)/g)]);
  assert.ok(inPage.length > 0 && inStyles.length > 0);
  for (const [, address = ''] of [...inPage, ...inStyles]) {
    assert.ok(files.has(address), address);
  }
});

test('only the web app has a way to all projects and to a new video', async () => {
  for (const [prefix, linkCount] of [['', 0], ['/projects/1f2e', 2]] as const) {
    const html = String((await loadEditorHtml('token', prefix))(null).content);
    assert.equal(html.match(/<a [^>]*href="\/"/g)?.length ?? 0, linkCount);
    assert.equal(html.includes('href="/new"'), prefix !== '');
    assert.ok(!html.includes('{{'));
  }
});

test('a video that has a story has a way back to it, also in a narrow window', async () => {
  const htmlWith = await loadEditorHtml('token', '/projects/1f2e');
  assert.equal(String(htmlWith('/projects/1f2e/story').content).match(/href="\/projects\/1f2e\/story">Story</g)?.length, 2);
  assert.ok(!String(htmlWith(null).content).includes('>Story<'));
});
