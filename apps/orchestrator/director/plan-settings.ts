// Which model each planning stage uses and how long its reply may be. Every value is
// configurable; these defaults are the plan's choices and are shown in every preview.
import type { Deck } from '../../../packages/contracts/src/deck.ts';

export interface StageSettings {
  model: string;
  maxTokens: number;
}

export interface PlanSettings {
  annotate: StageSettings;
  outline: StageSettings;
  narration: StageSettings;
  jobId: string;
  // How many scene narration requests may be in flight at once.
  narrationConcurrency: number;
}

export const DEFAULT_STAGE_MODELS: { annotate: StageSettings; outline: StageSettings; narration: StageSettings } = {
  // One sentence restating chart or table data: the smallest model is enough.
  annotate: { model: 'claude-haiku-5-5', maxTokens: 256 },
  // One call per video that decides scene grouping and focus: judgment matters, cost is small.
  outline: { model: 'claude-sonnet-5-5', maxTokens: 4096 },
  // The words the viewer hears, which must cite only real evidence ids.
  narration: { model: 'claude-sonnet-5-5', maxTokens: 2048 },
};

export function defaultPlanSettings(deck: Deck): PlanSettings {
  return {
    annotate: { ...DEFAULT_STAGE_MODELS.annotate },
    outline: { ...DEFAULT_STAGE_MODELS.outline },
    narration: { ...DEFAULT_STAGE_MODELS.narration },
    jobId: deck.id,
    narrationConcurrency: 4,
  };
}
