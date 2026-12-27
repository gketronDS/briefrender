// The page itself: its HTML, its style, its code and the fonts of slides and captions. Each is read
// once, under a fixed list of names. Only the HTML differs from one editor to another.
//
// The browser cannot run TypeScript, so Node removes the types, as it does for this program's own
// files. It leaves white space in their place, so a line number in the browser is the one here.
import { readFile } from 'node:fs/promises';
import { stripTypeScriptTypes } from 'node:module';
import { basename, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { CAPTION_FONT_PATH } from '../../packages/render/src/font-metrics.ts';
import { DRAWING_FONT_FOLDER } from '../../packages/render/src/slide/drawing-fonts.ts';
import { measuredFaces } from '../../packages/render/src/slide/text-fit.ts';

const PAGE_FOLDER = fileURLToPath(new URL('./page/', import.meta.url));
const PAGE_SCRIPTS = ['leftover-text.ts', 'main.ts', 'make-element.ts', 'plan-changes.ts', 'press-guard.ts', 'scene-block.ts', 'scene-list.ts', 'server-calls.ts', 'slide-picture.ts', 'voice-panel.ts'];
const PLAYER_SCRIPTS = ['frame-painter.ts', 'newest-answer.ts', 'playback.ts', 'player-clock.ts', 'player-elements.ts', 'player.ts', 'scene-media.ts', 'scene-window.ts', 'slide-canvas.ts', 'sound-start.ts', 'web-sound.ts'];
// The code that decides what a frame of the video shows. The browser runs it too, under its path in
// this repository, so that a page file imports it by the same relative path here and there. None of
// it may import zod or a module of Node; page-files.test.ts checks that.
const REPOSITORY = fileURLToPath(new URL('../../', import.meta.url));
const SHARED_SCRIPTS = [
  'packages/contracts/src/render-fps.ts',
  'packages/render/src/camera.ts',
  'packages/render/src/frame-at.ts',
  'packages/render/src/frame-pixels.ts',
  'packages/render/src/frame-time.ts',
];
const TOKEN_PLACE = '{{token}}';
const PREFIX_PLACE = '{{prefix}}';
const ALL_VIDEOS_PLACE = '{{all-videos}}';
const ALL_VIDEOS_LINK = '<a class="all-videos" href="/">All videos</a>';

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

export async function loadScript(path: string): Promise<PageFile> {
  return { contentType: 'text/javascript; charset=utf-8', content: withoutTypes(await readFile(path, 'utf8')) };
}

// `token` is what the page must send back with every change; see request-guard.ts. `prefix` is what
// it puts before the addresses it asks for: '' for the `script` command, which has only one video.
export async function loadEditorHtml(token: string, prefix: string): Promise<PageFile> {
  const html = await readFile(join(PAGE_FOLDER, 'index.html'), 'utf8');
  const content = html
    .replace(TOKEN_PLACE, token)
    .replace(PREFIX_PLACE, prefix)
    .replace(ALL_VIDEOS_PLACE, prefix === '' ? '' : ALL_VIDEOS_LINK);
  return { contentType: 'text/html; charset=utf-8', content };
}

// By address: everything that is the same for every video.
export async function loadPageFiles(): Promise<ReadonlyMap<string, PageFile>> {
  const files = new Map<string, PageFile>();
  for (const name of ['page.css', 'player/player.css']) {
    files.set(`/page/${name}`, { contentType: 'text/css; charset=utf-8', content: await readFile(join(PAGE_FOLDER, name)) });
  }
  files.set('/page/icon.svg', { contentType: 'image/svg+xml', content: await readFile(join(PAGE_FOLDER, 'icon.svg')) });
  for (const name of [...PAGE_SCRIPTS, ...PLAYER_SCRIPTS.map((script) => `player/${script}`)]) {
    files.set(`/page/${name}`, await loadScript(join(PAGE_FOLDER, name)));
  }
  for (const path of SHARED_SCRIPTS) {
    files.set(`/${path}`, await loadScript(join(REPOSITORY, path)));
  }
  const fontFiles = [basename(CAPTION_FONT_PATH), ...measuredFaces().map((face) => face.fileName)];
  for (const fileName of fontFiles) {
    const contentType = fileName.endsWith('.otf') ? 'font/otf' : 'font/ttf';
    files.set(fontAddress(fileName), { contentType, content: await readFile(join(DRAWING_FONT_FOLDER, fileName)) });
  }
  return files;
}
