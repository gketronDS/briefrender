// One web app (web-app.ts) for each workspace, made when someone of the workspace first comes. Each
// has a videos folder, editors and page secrets of its own. So a wrong address can at worst lead to
// nothing: no app knows another one's videos.
import { join } from 'node:path';
import { printableSentence } from '../../../../packages/contracts/src/printable-text.ts';
import type { CliIo } from '../../../cli/src/cli.ts';
import type { InterruptSignal } from '../../../cli/src/plan-command.ts';
import { createFolderProjects } from '../folder-projects.ts';
import { ProjectStoreProblem } from '../project-store.ts';
import type { ProjectStore } from '../project-store.ts';
import { createWebApp } from '../web-app.ts';
import type { WebApp, WebAppOptions } from '../web-app.ts';
import { escapeHtml } from './account-page-files.ts';

export interface WorkspaceAppsOptions extends Omit<WebAppOptions, 'store' | 'principal' | 'placeNote'> {
  // Holds one folder for each workspace, named by its id.
  videosFolder: string;
}

export interface WorkspaceApps {
  // `workspace` comes from the database, never from a request.
  appOf(workspace: { id: string; name: string }): Promise<WebApp | null>;
  close(signal: InterruptSignal): Promise<number>;
}

// The folder store names its folder when that cannot be read. On a server the terminal gets that
// sentence, and the customer one that says nothing about the server.
function hideFolder(store: ProjectStore, folder: string, { stderr }: CliIo): ProjectStore {
  const shown = printableSentence(folder);
  async function hiding<Result>(work: Promise<Result>): Promise<Result> {
    try {
      return await work;
    } catch (error) {
      if (!(error instanceof ProjectStoreProblem) || !error.message.includes(shown)) throw error;
      stderr.write(`${error.message}\n`);
      throw new ProjectStoreProblem('The videos of this workspace cannot be read at the moment. Try again later.');
    }
  }
  return {
    list: (principal) => hiding(store.list(principal)),
    open: (principal, id) => hiding(store.open(principal, id)),
    create: (principal, wanted, fill) => hiding(store.create(principal, wanted, fill)),
    change: (principal, id, work) => hiding(store.change(principal, id, work)),
  };
}

export function createWorkspaceApps({ videosFolder, ...options }: WorkspaceAppsOptions): WorkspaceApps {
  // An app stays until the server ends, as an editor does: work goes on when its tab is closed.
  const apps = new Map<string, Promise<WebApp>>();
  let isEnding = false;

  async function makeApp({ id, name }: { id: string; name: string }): Promise<WebApp> {
    const folder = join(videosFolder, id);
    return createWebApp({
      ...options,
      store: hideFolder(await createFolderProjects(folder, { mayBeMissing: true }), folder, options.terminal),
      // The app is shared by the members of the workspace, and a folder does not note who changed it.
      principal: { workspaceId: id, actor: `workspace:${id}` },
      placeNote: `<a class="note" href="/account">${escapeHtml(name)} · Account</a>`,
    });
  }

  // Null when the server is ending: an app made now would hear of no signal.
  function appOf(workspace: { id: string; name: string }): Promise<WebApp | null> {
    const kept = apps.get(workspace.id);
    if (kept !== undefined) {
      return kept;
    }
    if (isEnding) {
      return Promise.resolve(null);
    }
    const making = makeApp(workspace);
    apps.set(workspace.id, making);
    making.catch(() => apps.delete(workspace.id));
    return making;
  }

  // All at once, as web-app.ts closes its editors.
  async function close(signal: InterruptSignal): Promise<number> {
    isEnding = true;
    const exitCodes = await Promise.all([...apps.values()].map(async (making) => {
      const app = await making.catch(() => null);
      return app === null ? 0 : app.close(signal);
    }));
    return exitCodes.find((exitCode) => exitCode !== 0) ?? 0;
  }
  return { appOf, close };
}
