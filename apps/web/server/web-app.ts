// The web app: one address for all videos. `/` lists them; `/projects/<id>/` is the script editor
// (apps/script-editor) for one of them. Each video has an editor of its own, with its own token,
// files and work, so nothing of one video is reached through another. See docs/web-app.md.
import type { IncomingMessage, ServerResponse } from 'node:http';
import type { InterruptSignal } from '../../cli/src/plan-command.ts';
import { loadPageFiles } from '../../script-editor/page-files.ts';
import { listenLocally, openFolderEditor, sendJson, sendPageFile, sendRefusal } from '../../script-editor/server.ts';
import type { Answer, FolderEditorOptions, FolderEditorStart, ScriptServerStart } from '../../script-editor/server.ts';
import { loadListPageFiles, loadNotOpenedPage } from './list-page-files.ts';
import type { FirstVideoAdvice, ProjectListReply } from './list-types.ts';
import { ProjectStoreProblem } from './project-store.ts';
import type { OpenProject, Principal, ProjectStore } from './project-store.ts';

export interface WebAppOptions extends Omit<FolderEditorOptions, 'folder' | 'prefix' | 'save'> {
  store: ProjectStore;
  firstVideo: FirstVideoAdvice;
  // 0 takes any free port.
  port: number;
}

// The app has no sign-in: whoever sits at this computer is the only person there is. Everything that
// asks the store passes this value, so there is one place to change when that is no longer so.
export const LOCAL_PRINCIPAL: Principal = { workspaceId: 'local', actor: 'local' };

const PROJECT_PATH = /^\/projects\/([^/]+)(\/.*)$/;
const NOTHING_HERE = 'There is nothing at this address.';
const NOT_OPENED: FolderEditorStart = { status: 'failed', messages: ['This video cannot be opened. The list of videos says why, if the video is still there.'] };

// The id in an address, or null when the page would write that id in another way. So each video has
// exactly one address, and with it one editor.
function readId(written: string): string | null {
  try {
    const id = decodeURIComponent(written);
    return encodeURIComponent(id) === written ? id : null;
  } catch {
    return null;
  }
}

export async function startWebApp(options: WebAppOptions): Promise<ScriptServerStart> {
  const { store, firstVideo, port, ...editorOptions } = options;
  const files = new Map([...(await loadPageFiles()), ...(await loadListPageFiles())]);
  const notOpenedPage = await loadNotOpenedPage();
  // By id. An editor stays until the app ends, so a voice run goes on when its tab is closed.
  const editors = new Map<string, Promise<FolderEditorStart>>();
  let isEnding = false;

  // When the store itself cannot be read, the list says why; here it only means "not opened".
  async function findProject(id: string): Promise<OpenProject | null> {
    try {
      return await store.open(LOCAL_PRINCIPAL, id);
    } catch (error) {
      if (!(error instanceof ProjectStoreProblem)) throw error;
      return null;
    }
  }

  async function openEditor(id: string): Promise<FolderEditorStart> {
    const project = await findProject(id);
    if (project === null) {
      return NOT_OPENED;
    }
    return openFolderEditor({ ...editorOptions, folder: project.folder, prefix: `/projects/${encodeURIComponent(id)}` });
  }

  // The editor is noted before anything is awaited, so two requests that arrive together get the
  // same one, and close() misses none. One that failed is forgotten: the next request tries again.
  function editorOf(id: string): Promise<FolderEditorStart> {
    const kept = editors.get(id);
    if (kept !== undefined) {
      return kept;
    }
    if (isEnding) {
      return Promise.resolve({ status: 'failed', messages: ['The app is ending. Nothing was done.'] });
    }
    const opening = openEditor(id);
    editors.set(id, opening);
    opening.then(
      (opened) => opened.status === 'failed' && editors.delete(id),
      () => editors.delete(id),
    );
    return opening;
  }

  async function answerList(response: ServerResponse): Promise<void> {
    try {
      const reply: ProjectListReply = { ok: true, projects: await store.list(LOCAL_PRINCIPAL), firstVideo };
      sendJson(response, 200, reply);
    } catch (error) {
      if (!(error instanceof ProjectStoreProblem)) throw error;
      sendRefusal(response, 422, error.message);
    }
  }

  // `path` is the address inside the editor: what follows /projects/<id>.
  async function answerProject(id: string, request: IncomingMessage, response: ServerResponse, path: string, host: string): Promise<void> {
    const isPage = request.method === 'GET' && path === '/';
    // Looked up each time the page is opened, also when its editor is kept: the folder may be gone.
    if (isPage && (await findProject(id)) === null) {
      return sendPageFile(response, 404, notOpenedPage);
    }
    const opened = await editorOf(id);
    if (opened.status === 'ready') {
      return opened.editor.answer(request, response, path, host);
    }
    return isPage ? sendPageFile(response, 404, notOpenedPage) : sendRefusal(response, 404, opened.messages.join(' '));
  }

  const answer: Answer = async (request, response, path, host) => {
    const [, writtenId = '', editorPath = ''] = PROJECT_PATH.exec(path) ?? [];
    const id = readId(writtenId);
    if (id !== null && editorPath !== '') {
      return answerProject(id, request, response, editorPath, host);
    }
    if (path === '/api/projects' && request.method === 'GET') {
      return answerList(response);
    }
    sendRefusal(response, 404, NOTHING_HERE);
  };

  const listening = await listenLocally({ port, terminal: options.terminal, files, answer });
  if (listening.status === 'failed') {
    return listening;
  }
  const { address, endAfter } = listening.listener;

  async function closeEditor(opening: Promise<FolderEditorStart>, signal: InterruptSignal): Promise<number> {
    const opened = await opening.catch(() => NOT_OPENED);
    return opened.status === 'ready' ? opened.editor.close(signal) : 0;
  }

  // All of them at once: each has to hear of the signal now, not when another has finished.
  async function closeAll(signal: InterruptSignal): Promise<number> {
    isEnding = true;
    const exitCodes = await Promise.all([...editors.values()].map((opening) => closeEditor(opening, signal)));
    return exitCodes.find((exitCode) => exitCode !== 0) ?? 0;
  }
  return { status: 'listening', server: { address, close: (signal) => endAfter(closeAll(signal)) } };
}
