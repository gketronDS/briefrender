// What the story functions (story-folder.ts) take and give. Only types, and only type imports, so
// a page can use them without loading zod or Node.
import type { MaterialGap } from '../../../packages/contracts/src/source-material.ts';
import type { Story } from '../../../packages/contracts/src/story.ts';
import type { StoryWarning } from '../../orchestrator/story/change-story.ts';

export type { StoryWarning } from '../../orchestrator/story/change-story.ts';
export type { Audience, Quote, Statement, Story, StoryChange, StoryPoint, StoryRequest } from '../../../packages/contracts/src/story.ts';

export type StoryRefusalCode =
  // The audience or outcome is missing or cannot be used.
  | 'bad_request'
  // The folder has no source.json and no deck.json from a PowerPoint, PDF or notebook.
  | 'no_source'
  | 'source_unusable'
  | 'no_story'
  | 'story_unusable'
  // The story was changed since the caller read it: read it again.
  | 'stale_revision'
  | 'cannot_change'
  // The folder holds another source than the one the story was made from: propose a new story.
  | 'source_changed'
  // Going on would overwrite a person's work, or a story they approved; `replace` allows it.
  | 'would_replace_changes'
  | 'would_replace_brief'
  // The price that was approved is not the price of this run: show a new preview.
  | 'approval_does_not_fit'
  // The key, the tracking settings or the file of an experiment do not allow a run.
  | 'not_set_up'
  | 'busy'
  | 'cannot_write'
  | 'nothing_supported'
  | 'model_failed'
  | 'stopped';

export interface StoryRefusal {
  status: 'refused';
  code: StoryRefusalCode;
  // Plain sentences for people.
  message: string;
  // What this run may have cost. Null when nothing was sent, so trying again starts from nothing.
  cost: StoryCost | null;
}

export interface StoryCost {
  currency: 'USD';
  // The sum of the costs that are known.
  known: number;
  // Never less than what can be billed: a request without an answer counts at its highest price.
  atMost: number;
}

export interface StoryPreviewResult {
  status: 'ready';
  currency: 'USD';
  expectedCost: number;
  // The number to show before a person approves. A run stops before it can cost more.
  maxCost: number;
  // Pass it back to proposeStory when, and only when, the person approved `maxCost`.
  digest: string;
  sourceTitle: string;
  passages: number;
  // Null when the source is too long to read at once, and a model first picks what matters.
  passagesRead: number | null;
  gaps: MaterialGap[];
  models: string[];
  priceSource: string;
}

export interface StoryState {
  status: 'proposed' | 'approved';
  // `story.request` holds the audience and outcome that were asked for.
  story: Story;
  // About texts that a person wrote. They do not stop an approval.
  warnings: StoryWarning[];
}

export type StoryMode = { kind: 'stand_in' } | { kind: 'paid'; digest: string };
export type ReadStoryResult = StoryState | { status: 'not_proposed' } | StoryRefusal;
export type ProposeStoryResult = (StoryState & { cost: StoryCost; notes: string[] }) | StoryRefusal;
export type ChangeStoryResult = StoryState | StoryRefusal;
export type ApproveStoryResult = (StoryState & { briefPath: string }) | StoryRefusal;
