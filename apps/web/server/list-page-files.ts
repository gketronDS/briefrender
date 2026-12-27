// The files of the page "Your videos", under a fixed list of names, as page-files.ts does it for
// the editor. The two pages share the editor's icon and the Inter fonts.
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadScript } from '../../script-editor/page-files.ts';
import type { PageFile } from '../../script-editor/page-files.ts';

const CLIENT_FOLDER = fileURLToPath(new URL('../client/', import.meta.url));
const CLIENT_SCRIPTS = ['main.ts', 'project-card.ts', 'project-words.ts'];
const CLIENT_FONTS = ['source-serif-4-latin-400-normal.woff2', 'source-serif-4-latin-600-normal.woff2'];
// The client imports it as '../../script-editor/page/make-element.ts', and seen from /app/ that is
// this address: `..` stops at the root.
const SHARED_SCRIPT = 'script-editor/page/make-element.ts';
const APPS_FOLDER = fileURLToPath(new URL('../../', import.meta.url));

function loadHtml(name: string): Promise<PageFile> {
  return loadFile(name, 'text/html; charset=utf-8');
}

async function loadFile(name: string, contentType: string): Promise<PageFile> {
  return { contentType, content: await readFile(join(CLIENT_FOLDER, name)) };
}

// Shown in the place of an editor when a video cannot be opened.
export function loadNotOpenedPage(): Promise<PageFile> {
  return loadHtml('not-opened.html');
}

// By address.
export async function loadListPageFiles(): Promise<ReadonlyMap<string, PageFile>> {
  const files = new Map<string, PageFile>();
  files.set('/', await loadHtml('index.html'));
  files.set('/app/app.css', await loadFile('app.css', 'text/css; charset=utf-8'));
  for (const name of CLIENT_SCRIPTS) {
    files.set(`/app/${name}`, await loadScript(join(CLIENT_FOLDER, name)));
  }
  files.set(`/${SHARED_SCRIPT}`, await loadScript(join(APPS_FOLDER, SHARED_SCRIPT)));
  for (const name of CLIENT_FONTS) {
    files.set(`/app/fonts/${name}`, await loadFile(`fonts/${name}`, 'font/woff2'));
  }
  return files;
}
