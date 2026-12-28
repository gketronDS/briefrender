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
const PAGE_SCRIPTS = ['download-panel.ts', 'download-words.ts', 'inspector.ts', 'leftover-text.ts', 'main.ts', 'make-element.ts', 'plan-changes.ts', 'press-guard.ts', 'scene-block.ts', 'scene-captions.ts', 'scene-list.ts', 'scene-selection.ts', 'scene-strip.ts', 'scene-times.ts', 'server-calls.ts', 'slide-picture.ts', 'voice-panel.ts', 'workbench.ts'];
// The teleprompter and its recorder, in a folder of their own.
const RECORDING_SCRIPTS = ['face-look.ts', 'face-preview.ts', 'face-sentences.ts', 'face-setting.ts', 'moving-words.ts', 'reading-lines.ts', 'reading-options.ts', 'reading-pace.ts', 'record-takes.ts', 'recorder-panel.ts', 'recording-formats.ts', 'remembered-devices.ts', 'take-clock.ts', 'take-flow.ts', 'take-list.ts', 'take-player.ts', 'take-result.ts', 'take-saver.ts', 'take-sentences.ts', 'teleprompter-controls.ts', 'teleprompter-keys.ts', 'teleprompter-notice.ts', 'teleprompter-settings.ts', 'teleprompter.ts', 'voice-recorder.ts'].map((name) => `recording/${name}`);
const PAGE_STYLES = ['page.css', 'layout.css', 'download.css', 'player/player.css', 'recording/recording.css'];
const PLAYER_SCRIPTS = ['face-follower.ts', 'face-video.ts', 'frame-painter.ts', 'newest-answer.ts', 'playback.ts', 'player-clock.ts', 'player-elements.ts', 'player.ts', 'scene-media.ts', 'scene-window.ts', 'slide-canvas.ts', 'sound-start.ts', 'web-sound.ts'];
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
const BACK_PLACE = '{{back}}';
const STORY_PLACE = '{{story}}';
const NARROW_STORY_PLACE = '{{narrow-story}}';
const ALL_VIDEOS_LINK = '<a class="button" href="/">All projects</a>';
const NEW_VIDEO_LINK = '<a class="button" href="/new">New video</a>';
// The same link for a narrow window, which has no side panel.
const BACK_LINK = '<a class="button back" href="/" aria-label="All projects">‹</a>';
// The web app keeps this font. It has the same address there, so there is one copy of it.
const TITLE_FONT = 'source-serif-4-latin-600-normal.woff2';
const TITLE_FONT_FOLDER = fileURLToPath(new URL('../web/client/fonts/', import.meta.url));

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
// Gives the page for the address of the video's story, or for null when there is no story.
export async function loadEditorHtml(token: string, prefix: string): Promise<(storyAddress: string | null) => PageFile> {
  const html = await readFile(join(PAGE_FOLDER, 'index.html'), 'utf8');
  const content = html
    .replace(TOKEN_PLACE, token)
    .replace(PREFIX_PLACE, prefix)
    .replace(BACK_PLACE, prefix === '' ? '' : BACK_LINK)
    .replace(ALL_VIDEOS_PLACE, prefix === '' ? '' : `${ALL_VIDEOS_LINK}\n    ${NEW_VIDEO_LINK}`);
  return (storyAddress) => {
    const storyLink = (className: string) => (storyAddress === null ? '' : `<a class="${className}" href="${storyAddress}">Story</a>`);
    // The second one is for a narrow window, as BACK_LINK.
    const withLinks = content.replace(STORY_PLACE, storyLink('button')).replace(NARROW_STORY_PLACE, storyLink('button narrow-story'));
    return { contentType: 'text/html; charset=utf-8', content: withLinks };
  };
}

// By address: everything that is the same for every video.
export async function loadPageFiles(): Promise<ReadonlyMap<string, PageFile>> {
  const files = new Map<string, PageFile>();
  for (const name of PAGE_STYLES) {
    files.set(`/page/${name}`, { contentType: 'text/css; charset=utf-8', content: await readFile(join(PAGE_FOLDER, name)) });
  }
  files.set('/page/icon.svg', { contentType: 'image/svg+xml', content: await readFile(join(PAGE_FOLDER, 'icon.svg')) });
  for (const name of [...PAGE_SCRIPTS, ...RECORDING_SCRIPTS, ...PLAYER_SCRIPTS.map((script) => `player/${script}`)]) {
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
  files.set(`/app/fonts/${TITLE_FONT}`, { contentType: 'font/woff2', content: await readFile(join(TITLE_FONT_FOLDER, TITLE_FONT)) });
  return files;
}
