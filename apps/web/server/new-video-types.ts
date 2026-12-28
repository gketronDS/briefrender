// What the server and the page "New video" say to each other. The page loads this file for its few
// constants, so it imports nothing that runs.
import type { Refusal } from '../../script-editor/script-types.ts';
import type { ProjectState } from './project-store.ts';

export const MAX_TITLE_LENGTH = 80;

// The words that go with a file, as JSON in this header: the body is the file itself. They are
// encoded as in an address, because a header holds only plain letters.
export const NEW_VIDEO_HEADER = 'x-new-video';

// Both null for the sample, which the server has already.
export interface NewVideoWords {
  title: string;
  fileName: string | null;
  link: string | null;
  // For a link to a folder: read all of it, and do not ask for one of its notebooks.
  wholeFolder: boolean;
}

// What a link leads to, for people, and a name for the video.
export interface LinkWords {
  sourceName: string;
  title: string;
}

export type LinkReply = ({ ok: true } & LinkWords) | Refusal;

// One of several in a folder on GitHub. Its link can be used like a pasted one.
export interface NotebookLink {
  name: string;
  link: string;
}

// 'source' reads what the person chose, 'slides' makes new ones from an approved story.
export type MakingStep = 'source' | 'slides' | 'scenes' | 'words';

export interface MakingWords {
  title: string;
  sourceName: string;
  // The ones that this video needs, in the order in which they are done.
  steps: readonly MakingStep[];
  // Why the slides have no pictures, or null. The video is then kept, but it cannot be played.
  noPictures: string | null;
  // What the step does just now, as 'Reading the repository', or null.
  doing: string | null;
}

export interface ReadyVideo {
  // Not always the one that was asked for: it may have been taken.
  title: string;
  projectId: string;
  // A 'draft' is only read; its story comes next.
  made: ProjectState;
  sceneTitles: string[];
}

export type MakingView =
  // Nothing was made since the app started.
  | { state: 'none' }
  // `step` is the one that is being done.
  | (MakingWords & { state: 'running'; step: MakingStep })
  | (MakingWords & { state: 'failed'; step: MakingStep; messages: string[] })
  | (MakingWords & ReadyVideo & { state: 'ready' });

// The link led to a folder with notebooks. Nothing was made; the person picks one, or the whole folder.
export interface NotebookChoice {
  state: 'choose';
  // Of the folder, which can also be read as a whole.
  link: string;
  notebooks: NotebookLink[];
  // GitHub lists no more of the folder than these.
  mayBeMore: boolean;
}

export type NewVideoReply = { ok: true; sample: { sourceName: string; title: string }; making: MakingView | NotebookChoice } | Refusal;
