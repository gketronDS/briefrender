// Where the web app finds the user's videos. The rest of the app knows only what is in this file,
// so the videos can come from a folder (folder-projects.ts) or, later, from somewhere else.

export interface ProjectSummary {
  // Only the store knows what an id means. Everyone else hands it back as it is.
  id: string;
  // Ready to be shown: without invisible characters.
  title: string;
  // Null where it is not known.
  sceneCount: number | null;
  totalSeconds: number | null;
  // An ISO 8601 time.
  changedAt: string | null;
  // One sentence that says why this video cannot be opened, or null when it can. A second line, if
  // there is one, is a command for the terminal.
  problem: string | null;
}

export interface OpenProject {
  // The job folder that the editor works in.
  folder: string;
}

// For whom the store is asked. A store with several people's videos answers by it.
export interface Principal {
  workspaceId: string;
  // Who does it, for a store that writes that down.
  actor: string;
}

export interface ProjectStore {
  // In the order in which they are shown. Throws a ProjectStoreProblem when nothing can be listed.
  list(principal: Principal): Promise<ProjectSummary[]>;
  // Null when there is no such video, or none that can be opened.
  open(principal: Principal, id: string): Promise<OpenProject | null>;
}

// Something a person can put right. The message is a sentence for the page.
export class ProjectStoreProblem extends Error {}
