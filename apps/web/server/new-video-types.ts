// What the server and the page "New video" say to each other. The page loads this file for its few
// constants, so it imports nothing that runs.
import type { Refusal } from '../../script-editor/script-types.ts';

export const MAX_TITLE_LENGTH = 80;
export const MAX_OUTCOME_LENGTH = 500;

// The words that go with a file, as JSON in this header: the body is the file itself. They are
// encoded as in an address, because a header holds only plain letters.
export const NEW_VIDEO_HEADER = 'x-new-video';

export interface NewVideoWords {
  title: string;
  outcome: string;
  // Null for the sample, which the server has already.
  fileName: string | null;
}

// In the order in which they are done.
export const MAKING_STEPS = ['source', 'scenes', 'words'] as const;
export type MakingStep = (typeof MAKING_STEPS)[number];

interface MakingWords {
  title: string;
  outcome: string;
  sourceName: string;
  // Why the slides have no pictures, or null. The video is then kept, but it cannot be played.
  noPictures: string | null;
}

export type MakingView =
  // Nothing was made since the app started.
  | { state: 'none' }
  // `step` is the one that is being done.
  | (MakingWords & { state: 'running'; step: MakingStep })
  | (MakingWords & { state: 'failed'; step: MakingStep; messages: string[] })
  | (MakingWords & { state: 'ready'; projectId: string; sceneTitles: string[] });

export type NewVideoReply = { ok: true; sample: { sourceName: string; title: string }; making: MakingView } | Refusal;
