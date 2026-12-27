// The page itself: its HTML, its style, its code and the slide fonts. All of it is read once when
// the server starts, under a fixed list of names.
//
// The browser cannot run TypeScript, so Node removes the types, as it does for this program's own
// files. It leaves white space in their place, so a line number in the browser is the one here.
import { readFile } from 'node:fs/promises';
import { stripTypeScriptTypes } from 'node:module';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { DRAWING_FONT_FOLDER } from '../../packages/render/src/slide/drawing-fonts.ts';
import { measuredFaces } from '../../packages/render/src/slide/text-fit.ts';

const PAGE_FOLDER = fileURLToPath(new URL('./page/', import.meta.url));
const PAGE_SCRIPTS = ['leftover-text.ts', 'main.ts', 'make-element.ts', 'plan-changes.ts', 'press-guard.ts', 'scene-block.ts', 'scene-list.ts', 'server-calls.ts', 'slide-picture.ts', 'voice-panel.ts'];
// The teleprompter and its recorder, in a folder of their own.
const RECORDING_SCRIPTS = ['moving-words.ts', 'reading-lines.ts', 'reading-options.ts', 'reading-pace.ts', 'record-takes.ts', 'recorder-panel.ts', 'take-clock.ts', 'take-flow.ts', 'take-list.ts', 'take-result.ts', 'take-saver.ts', 'take-sentences.ts', 'teleprompter-controls.ts', 'teleprompter-keys.ts', 'teleprompter-notice.ts', 'teleprompter-settings.ts', 'teleprompter.ts', 'voice-recorder.ts'].map((name) => `recording/${name}`);
const PAGE_STYLES = ['page.css', 'recording/recording.css'];
const TOKEN_PLACE = '{{token}}';

export interface PageFile {
  contentType: string;
  content: string | Buffer;
}

// The names are plain file names (the manifest allows no others), so nothing needs escaping.
export function fontAddress(fontFile: string): string {
  return `/fonts/${fontFile}`;
}

// Node warns once that this function is experimental. The person who starts the editor can do
// nothing about it, so this one warning is left out; any other is still shown.
function withoutTypes(source: string): string {
  const emitWarning = process.emitWarning;
  process.emitWarning = ((warning: string | Error, ...rest: unknown[]) => {
    if (!String(warning).includes('stripTypeScriptTypes')) {
      Reflect.apply(emitWarning, process, [warning, ...rest]);
    }
  }) as typeof process.emitWarning;
  try {
    return stripTypeScriptTypes(source);
  } finally {
    process.emitWarning = emitWarning;
  }
}

// By address. `token` is what the page must send back with every change; see request-guard.ts.
export async function loadPageFiles(token: string): Promise<ReadonlyMap<string, PageFile>> {
  const files = new Map<string, PageFile>();
  const html = await readFile(join(PAGE_FOLDER, 'index.html'), 'utf8');
  files.set('/', { contentType: 'text/html; charset=utf-8', content: html.replace(TOKEN_PLACE, token) });
  for (const name of PAGE_STYLES) {
    files.set(`/page/${name}`, { contentType: 'text/css; charset=utf-8', content: await readFile(join(PAGE_FOLDER, name)) });
  }
  files.set('/page/icon.svg', { contentType: 'image/svg+xml', content: await readFile(join(PAGE_FOLDER, 'icon.svg')) });
  for (const name of [...PAGE_SCRIPTS, ...RECORDING_SCRIPTS]) {
    const source = await readFile(join(PAGE_FOLDER, name), 'utf8');
    files.set(`/page/${name}`, { contentType: 'text/javascript; charset=utf-8', content: withoutTypes(source) });
  }
  for (const { fileName } of measuredFaces()) {
    const contentType = fileName.endsWith('.otf') ? 'font/otf' : 'font/ttf';
    files.set(fontAddress(fileName), { contentType, content: await readFile(join(DRAWING_FONT_FOLDER, fileName)) });
  }
  return files;
}
