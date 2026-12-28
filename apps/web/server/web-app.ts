// The web app: one address for all videos. `/` lists them; `/new` makes one; `/projects/<id>/` is the
// script editor (apps/script-editor) for one of them, and `/projects/<id>/story` is the page where its
// story is proposed and approved. Each video has an editor of its own, with its own token,
// files and work, so nothing of one video is reached through another. See docs/web-app.md.
import { randomBytes } from 'node:crypto';
import type { IncomingMessage, ServerResponse } from 'node:http';
import type { InterruptSignal } from '../../cli/src/plan-command.ts';
import { loadPageFiles } from '../../script-editor/page-files.ts';
import type { PageFile } from '../../script-editor/page-files.ts';
import type { Refusal } from '../../script-editor/script-types.ts';
import { listenLocally, openFolderEditor, sendJson, sendPageFile, sendRefusal } from '../../script-editor/server.ts';
import type { Answer, FolderEditorOptions, FolderEditorStart, ScriptServerStart } from '../../script-editor/server.ts';
import { loadListPageFiles, loadNewVideoPage, loadNotOpenedPage, loadStoryPage } from './list-page-files.ts';
import type { ProjectListReply } from './list-types.ts';
import type { LinkTools, RunCommand } from './make-video.ts';
import { createNewVideos } from './new-video.ts';
import { sentenceWithoutFolder } from './problem-sentence.ts';
import { ProjectStoreProblem } from './project-store.ts';
import type { OpenProject, Principal, ProjectStore } from './project-store.ts';
import { loadSampleBrief } from './sample-brief.ts';
import { createStoryPages } from './story-pages.ts';
import { hasStory } from './story-step.ts';
import type { StoryTools } from './story-step.ts';

export interface WebAppOptions extends Omit<FolderEditorOptions, 'folder' | 'prefix' | 'save' | 'storyAddress'> {
  store: ProjectStore;
  // Runs a command of the command line without any key; see make-video.ts.
  runCommand: RunCommand;
  // Opens a link that a new video is made from. No key goes with it.
  links: LinkTools;
  // For a story that is paid for. The Anthropic key in it goes to the story step and nowhere else.
  story: StoryTools;
  // For whom this app is: every question to the store is asked for them. A server with accounts has
  // one app for each workspace; see accounts/signed-in-app.ts.
  principal: Principal;
  // What loadSharedFiles gives, read once for all apps of a server.
  sharedFiles: ReadonlyMap<string, PageFile>;
  // HTML in the place of "On this computer" at the top of the pages.
  placeNote?: string | undefined;
}

export interface StartWebAppOptions extends Omit<WebAppOptions, 'principal' | 'sharedFiles' | 'placeNote'> {
  // 0 takes any free port.
  port: number;
}

export interface WebApp {
  // Every address of the app, its pages and scripts too.
  answer: Answer;
  // Ends all its editors and work; see ScriptServer.close. The server itself goes on.
  close(signal: InterruptSignal): Promise<number>;
}

// Without accounts there is no sign-in: whoever sits at this computer is the only person there is.
export const LOCAL_PRINCIPAL: Principal = { workspaceId: 'local', actor: 'local' };

const LOCAL_NOTE = '<p class="note">On this computer</p>';

const PROJECT_PATH = /^\/projects\/([^/]+)(\/.*)$/;
// An address typed or copied without its last slash leads to the one with it. Only for a plain id, as
// a hash or a UUID is: nothing else that is asked for becomes part of an address in the answer.
const PROJECT_WITHOUT_SLASH = /^\/projects\/[\w-]+$/;
const NOTHING_HERE = 'There is nothing at this address.';
const NO_SUCH_VIDEO = 'There is no video at this address. Perhaps it was renamed, moved or deleted.';
const JUST_CHANGED = 'Its files changed while it was being opened. Reload this page to try again.';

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

// By address: everything that is the same for everyone, and holds nothing of anyone.
export async function loadSharedFiles(): Promise<ReadonlyMap<string, PageFile>> {
  return new Map([...(await loadPageFiles()), ...(await loadListPageFiles())]);
}

export async function createWebApp(options: WebAppOptions): Promise<WebApp> {
  const { store, runCommand, links, story, principal, sharedFiles, placeNote = LOCAL_NOTE, ...editorOptions } = options;
  const withPlace = (file: PageFile): PageFile => ({ ...file, content: String(file.content).replace(LOCAL_NOTE, () => placeNote) });
  // Of the page /new. The list changes nothing, so it has none.
  const token = randomBytes(32).toString('hex');
  const listPage = sharedFiles.get('/');
  if (listPage === undefined) {
    throw new Error('The page with the list of videos is missing.');
  }
  const files = new Map([...sharedFiles, ['/', withPlace(listPage)], ['/new', withPlace(await loadNewVideoPage(token))]]);
  const newVideos = createNewVideos({ store, principal, runCommand, links, sample: await loadSampleBrief(), token, terminal: options.terminal });
  const storyPage = await loadStoryPage();
  const stories = createStoryPages({
    store,
    principal,
    runCommand,
    tools: story,
    terminal: options.terminal,
    html: (storyToken, prefix) => withPlace(storyPage(storyToken, prefix)),
    inEditorTurn: (id) => (work) => inEditorTurn(id, work),
  });
  const loadedNotOpenedPage = await loadNotOpenedPage();
  const notOpenedPage = (reasons: string[]) => withPlace(loadedNotOpenedPage(reasons));
  // By id. An editor stays until the app ends, so a voice run goes on when its tab is closed.
  const editors = new Map<string, Promise<FolderEditorStart>>();
  let isEnding = false;

  // When the store itself cannot be read, whyNotOpened hears of it again.
  async function findProject(id: string): Promise<OpenProject | null> {
    try {
      return await store.open(principal, id);
    } catch (error) {
      if (!(error instanceof ProjectStoreProblem)) throw error;
      return null;
    }
  }

  // open() does not say why it gives nothing; the list does, for every video.
  async function whyNotOpened(id: string): Promise<string> {
    try {
      const project = (await store.list(principal)).find((one) => one.id === id);
      return project === undefined ? NO_SUCH_VIDEO : (project.problem ?? JUST_CHANGED);
    } catch (error) {
      if (!(error instanceof ProjectStoreProblem)) throw error;
      return error.message;
    }
  }

  async function openEditor(id: string): Promise<FolderEditorStart> {
    const project = await findProject(id);
    if (project === null) {
      return { status: 'failed', messages: [await whyNotOpened(id)] };
    }
    const { folder } = project;
    const prefix = `/projects/${encodeURIComponent(id)}`;
    const storyAddress = async () => ((await hasStory(folder)) ? `${prefix}/story` : null);
    const opened = await openFolderEditor({ ...editorOptions, folder, prefix, storyAddress });
    if (opened.status === 'ready') {
      return opened;
    }
    return { status: 'failed', messages: opened.messages.map((message) => sentenceWithoutFolder(message, folder)) };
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

  // A video that is made again gets new files. Its editor does nothing else meanwhile, and one that is
  // not open yet is opened for that. A draft has no editor, and neither has a video that is broken.
  async function inEditorTurn<Result>(id: string, work: () => Promise<Result>): Promise<Result | Refusal> {
    const project = await findProject(id);
    const opened = project?.state === 'video' ? await editorOf(id) : null;
    return opened?.status === 'ready' ? opened.editor.alone(work) : work();
  }

  async function answerList(response: ServerResponse): Promise<void> {
    try {
      const reply: ProjectListReply = { ok: true, projects: await store.list(principal) };
      sendJson(response, 200, reply);
    } catch (error) {
      if (!(error instanceof ProjectStoreProblem)) throw error;
      sendRefusal(response, 422, error.message);
    }
  }

  // `path` is the address inside the editor: what follows /projects/<id>.
  async function answerProject(id: string, request: IncomingMessage, response: ServerResponse, path: string, host: string): Promise<void> {
    const isPage = request.method === 'GET' && path === '/';
    const isStory = path === '/story' || path.startsWith('/story/');
    const isStoryPage = request.method === 'GET' && path === '/story';
    // Looked up each time a page is opened, also when its editor is kept: the folder may be gone.
    if (isPage || isStoryPage || (isStory && !stories.knows(id))) {
      const project = await findProject(id);
      if (project === null) {
        const reason = await whyNotOpened(id);
        return isPage || isStoryPage ? sendPageFile(response, 404, notOpenedPage([reason])) : sendRefusal(response, 404, reason);
      }
      if (isPage && project.state === 'draft') {
        response.writeHead(302, { location: `/projects/${encodeURIComponent(id)}/story` }).end();
        return;
      }
    }
    if (isStory) {
      return stories.answer(id, request, response, path, host);
    }
    const opened = await editorOf(id);
    if (opened.status === 'ready') {
      return opened.editor.answer(request, response, path, host);
    }
    return isPage ? sendPageFile(response, 404, notOpenedPage(opened.messages)) : sendRefusal(response, 404, opened.messages.join(' '));
  }

  const answer: Answer = async (request, response, path, host) => {
    const file = request.method === 'GET' ? files.get(path) : undefined;
    if (file !== undefined) {
      return sendPageFile(response, 200, file);
    }
    const [, writtenId = '', editorPath = ''] = PROJECT_PATH.exec(path) ?? [];
    const id = readId(writtenId);
    if (id !== null && editorPath !== '') {
      return answerProject(id, request, response, editorPath, host);
    }
    if (PROJECT_WITHOUT_SLASH.test(path) && request.method === 'GET') {
      response.writeHead(302, { location: `${path}/` }).end();
      return;
    }
    if (path === '/api/projects' && request.method === 'GET') {
      return answerList(response);
    }
    if (path === '/api/new-video' && request.method === 'GET') {
      return newVideos.answerView(response);
    }
    if (path === '/api/new-video' && request.method === 'POST') {
      return newVideos.answerMake(request, response, host);
    }
    if (path === '/api/new-video/link' && request.method === 'POST') {
      return newVideos.answerLink(request, response, host);
    }
    if (path === '/api/new-video/forget-choice' && request.method === 'POST') {
      return newVideos.answerForgetChoice(request, response, host);
    }
    sendRefusal(response, 404, NOTHING_HERE);
  };

  async function closeEditor(opening: Promise<FolderEditorStart>, signal: InterruptSignal): Promise<number> {
    const opened = await opening.catch(() => null);
    return opened?.status === 'ready' ? opened.editor.close(signal) : 0;
  }

  // All of them at once: each has to hear of the signal now, not when another has finished.
  async function closeAll(signal: InterruptSignal): Promise<number> {
    isEnding = true;
    const newVideoEnded = newVideos.end();
    const exitCodes = await Promise.all([stories.end(signal), ...[...editors.values()].map((opening) => closeEditor(opening, signal))]);
    await newVideoEnded;
    return exitCodes.find((exitCode) => exitCode !== 0) ?? 0;
  }
  return { answer, close: closeAll };
}

export async function startWebApp({ port, ...options }: StartWebAppOptions): Promise<ScriptServerStart> {
  const app = await createWebApp({ ...options, principal: LOCAL_PRINCIPAL, sharedFiles: await loadSharedFiles() });
  const listening = await listenLocally({ port, terminal: options.terminal, files: new Map(), answer: app.answer });
  if (listening.status === 'failed') {
    return listening;
  }
  const { address, endAfter } = listening.listener;
  return { status: 'listening', server: { address, close: (signal) => endAfter(app.close(signal)) } };
}
