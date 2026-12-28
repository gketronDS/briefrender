// The files of the pages "Your videos", "New video" and "Story", under a fixed list of names, as
// page-files.ts does it for the editor. They share the editor's icon and the Inter fonts.
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadScript } from '../../script-editor/page-files.ts';
import type { PageFile } from '../../script-editor/page-files.ts';

const CLIENT_FOLDER = fileURLToPath(new URL('../client/', import.meta.url));
const TOKEN_PLACE = '{{token}}';
const PREFIX_PLACE = '{{prefix}}';
const REASONS_PLACE = '{{reasons}}';
const CLIENT_SCRIPTS = ['main.ts', 'making-list.ts', 'making-section.ts', 'new-video-calls.ts', 'new-video-words.ts', 'new-video.ts', 'page-sections.ts', 'project-card.ts', 'project-words.ts', 'source-kinds.ts', 'story-calls.ts', 'story-points.ts', 'story-question.ts', 'story-spoken.ts', 'story-words.ts', 'story.ts'];
const CLIENT_STYLES = ['app.css', 'new-video.css', 'story.css'];
const CLIENT_FONTS = ['source-serif-4-latin-400-normal.woff2', 'source-serif-4-latin-600-normal.woff2'];
// The client imports the first as '../../script-editor/page/make-element.ts', and seen from /app/
// that is this address: `..` stops at the root. The others it imports as '../server/...'.
const SHARED_SCRIPT = 'script-editor/page/make-element.ts';
const SERVER_SCRIPTS = ['server/new-video-types.ts', 'server/story-types.ts'];
// source-kinds.ts imports it. It imports nothing itself.
const CONTRACT_SCRIPT = 'packages/contracts/src/intake-files.ts';
const APPS_FOLDER = fileURLToPath(new URL('../../', import.meta.url));

function loadHtml(name: string): Promise<PageFile> {
  return loadFile(name, 'text/html; charset=utf-8');
}

async function loadFile(name: string, contentType: string): Promise<PageFile> {
  return { contentType, content: await readFile(join(CLIENT_FOLDER, name)) };
}

function escapeHtml(text: string): string {
  return text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
}

// Shown in the place of an editor when a video cannot be opened. The reasons may quote a file, so
// they stand in the page as text only.
export async function loadNotOpenedPage(): Promise<(reasons: string[]) => PageFile> {
  const { contentType, content } = await loadHtml('not-opened.html');
  const [before = '', after = ''] = String(content).split(REASONS_PLACE);
  return (reasons) => ({ contentType, content: `${before}${reasons.map((reason) => `<p>${escapeHtml(reason)}</p>`).join('\n    ')}${after}` });
}

// `token` is what the page must send back with a file; see request-guard.ts.
export async function loadNewVideoPage(token: string): Promise<PageFile> {
  const { contentType, content } = await loadHtml('new-video.html');
  return { contentType, content: String(content).replace(TOKEN_PLACE, token) };
}

// For one project: `prefix` is what the page puts before the addresses it asks for.
export async function loadStoryPage(): Promise<(token: string, prefix: string) => PageFile> {
  const { contentType, content } = await loadHtml('story.html');
  return (token, prefix) => ({ contentType, content: String(content).replace(TOKEN_PLACE, token).replace(PREFIX_PLACE, prefix) });
}

// By address.
export async function loadListPageFiles(): Promise<ReadonlyMap<string, PageFile>> {
  const files = new Map<string, PageFile>();
  files.set('/', await loadHtml('index.html'));
  for (const name of CLIENT_STYLES) {
    files.set(`/app/${name}`, await loadFile(name, 'text/css; charset=utf-8'));
  }
  for (const name of CLIENT_SCRIPTS) {
    files.set(`/app/${name}`, await loadScript(join(CLIENT_FOLDER, name)));
  }
  files.set(`/${SHARED_SCRIPT}`, await loadScript(join(APPS_FOLDER, SHARED_SCRIPT)));
  files.set(`/${CONTRACT_SCRIPT}`, await loadScript(join(APPS_FOLDER, '..', CONTRACT_SCRIPT)));
  for (const path of SERVER_SCRIPTS) {
    files.set(`/${path}`, await loadScript(join(APPS_FOLDER, 'web', path)));
  }
  for (const name of CLIENT_FONTS) {
    files.set(`/app/fonts/${name}`, await loadFile(`fonts/${name}`, 'font/woff2'));
  }
  return files;
}
