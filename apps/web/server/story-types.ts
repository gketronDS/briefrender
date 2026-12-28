// What the server and the page "Story" say to each other. The page loads this file for its few
// constants, so it imports nothing that runs.
import type { Refusal } from '../../script-editor/script-types.ts';
import type { MakingView } from './new-video-types.ts';

export type Audience = 'client' | 'public' | 'executive';

// The limits of story.json (packages/contracts/src/story.ts), which the page cannot load.
export const STORY_LIMITS = { outcome: 200, title: 70, heading: 70, statement: 90 } as const;

export interface StoryQuestion {
  audience: Audience;
  // What the viewer should be able to do afterwards.
  outcome: string;
}

export interface QuoteView {
  text: string;
  // 'churn.ipynb, cell 7'
  place: string;
  // An https address that opens this very spot, if there is one.
  url: string | null;
}

export interface StatementView {
  id: string;
  text: string;
  // True once a person has changed the text.
  isOwnWords: boolean;
  quotes: QuoteView[];
}

export interface PointView {
  id: string;
  heading: string;
  isOwnWords: boolean;
  statements: StatementView[];
}

export interface StoryView {
  // Goes back with every change, so that an old page cannot change a newer story.
  revision: number;
  isApproved: boolean;
  // Made for free of copied sentences, not written by a model.
  isCopied: boolean;
  question: StoryQuestion;
  title: string;
  isOwnTitle: boolean;
  points: PointView[];
  leftOut: { topic: string; reason: string }[];
  takenOut: { text: string; explanation: string }[];
  // About texts of the person. `id` is a point, a statement or 'title'.
  warnings: { id: string; message: string }[];
  // How much of the source was read for it.
  passages: number;
  passagesRead: number;
}

// What the project's files say.
export interface StoryFiles {
  sourceName: string;
  // Why no story can be proposed from this source, or null.
  sourceProblem: string | null;
  story: StoryView | null;
  // Why story.json cannot be used, or null.
  storyProblem: string | null;
  // 'other': there is a video, but not one of this approved story.
  video: 'none' | 'other' | 'of this story';
  // Whether a first cut can be made of the slides as they are, without a story. A document has none,
  // and the cells of a notebook have no picture to show.
  canKeepSlides: boolean;
  // What they are called.
  slideWord: 'slides' | 'pages';
  // False when the slides could not be drawn here: a video of them can then not be played.
  slidesHavePictures: boolean;
  hasVoice: boolean;
  // The spoken words of the video, or null while there is no video.
  words: WordsView | null;
}

export interface WordsView {
  // For free from the slides, not written by a model.
  areCopied: boolean;
  // By the person, in the editor.
  areChanged: boolean;
  // Null when the slides do not say for whom they are.
  viewer: StoryQuestion | null;
}

export type RunCost = { known: string; atMost: string };

// The latest run since the app started: a story that is proposed, or the spoken words of the video.
export type StoryRunView =
  | { state: 'none' }
  | { state: 'running'; what: 'story' | 'words'; isPaid: boolean; isStopping: boolean; seconds: number }
  // `cost` is null when nothing was sent, and 'unknown' after an error in this program. `messages` say why nothing was
  // written, or for a finished run what else to know.
  | { state: 'ended'; what: 'story' | 'words'; isPaid: boolean; result: 'written' | 'stopped' | 'failed'; messages: string[]; cost: RunCost | 'unknown' | null };

export interface StoryPage {
  title: string;
  // Null while work is going on: the files are changing then.
  files: StoryFiles | null;
  run: StoryRunView;
  making: MakingView;
  // Goes up when a run starts, so each price is good for one run.
  turn: number;
  // Why a paid proposal is not possible here, or null when it is.
  noPaidReason: string | null;
}

export interface StoryPrice {
  // 'at most' is never less than the run can cost.
  atMost: string;
  expected: string;
  // Stands for this very price; goes back only when the person has approved it.
  digest: string;
  // Goes back with a proposal. Each price can be used for one: see project-story.ts.
  turn: number;
  passages: number;
  // Null when a small model first picks what matters.
  passagesRead: number | null;
  gaps: { place: string; reason: string }[];
  // What a run also sends to the person's own tracking server, or null.
  tracking: string | null;
}

export type WordsPrice = Pick<StoryPrice, 'atMost' | 'expected' | 'digest' | 'turn' | 'tracking'>;

export interface WordsBody {
  turn: number;
  // Of the approved price.
  digest: string;
  // Whether words that a person changed, or that a model wrote, may be replaced.
  replace: boolean;
}

export type ProposeBody = StoryQuestion & {
  turn: number;
  // The digest of the approved price, or null for the free story.
  digest: string | null;
  // Whether a story that a person changed may be replaced.
  replace: boolean;
};

// Each is something the person was asked and agreed to.
export type ApproveReplacement = 'would_replace_brief' | 'would_replace_video';

export interface ApproveBody {
  revision: number;
  replace: ApproveReplacement[];
}

export interface StoryRefusalReply extends Omit<Refusal, 'reason'> {
  // A code of the story step (story-results.ts), or one of these.
  reason: Refusal['reason'] | 'would_replace_changes' | 'would_replace_brief' | 'would_replace_video' | 'would_replace_words' | 'stale_revision' | 'approval_does_not_fit' | 'price_used';
}

export type StoryPageReply = ({ ok: true } & StoryPage) | StoryRefusalReply;
export type StoryPriceReply = { ok: true; price: StoryPrice } | StoryRefusalReply;
export type WordsPriceReply = { ok: true; price: WordsPrice } | StoryRefusalReply;
export type StoryDoneReply = { ok: true } | StoryRefusalReply;
