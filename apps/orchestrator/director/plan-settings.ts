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
  // The elements that show a recorded fact, which narration must be able to cite (from
  // deck-facts.json). Absent when there is no such record. It is a setting because it changes
  // what a run sends: the preview then counts it, and the digest the owner confirms covers it.
  factBackedElementIds?: string[];
  // Those of them that are parts of one chart: its values and categories. They can be cited
  // like any other, but the camera does not visit them, and when a scene's length is planned
  // all parts on one slide count as one element.
  chartPartElementIds?: string[];
}

interface DefaultStageModels {
  readonly annotate: Readonly<StageSettings>;
  readonly outline: Readonly<StageSettings>;
  readonly narration: Readonly<StageSettings>;
}

// Frozen, object and each stage, so no caller can change the defaults for everyone else.
export const DEFAULT_STAGE_MODELS: DefaultStageModels = Object.freeze({
  // One sentence restating chart or table data: the smallest model is enough.
  annotate: Object.freeze({ model: 'claude-haiku-5-5', maxTokens: 256 }),
  // One call per video that decides scene grouping and focus: judgment matters, cost is small.
  outline: Object.freeze({ model: 'claude-sonnet-5-5', maxTokens: 4096 }),
  // The words the viewer hears, which must cite only real evidence ids.
  narration: Object.freeze({ model: 'claude-sonnet-5-5', maxTokens: 2048 }),
});

// New objects each call (copies of the defaults), which the caller may change.
export function defaultPlanSettings(deck: Deck): PlanSettings {
  return {
    annotate: { ...DEFAULT_STAGE_MODELS.annotate },
    outline: { ...DEFAULT_STAGE_MODELS.outline },
    narration: { ...DEFAULT_STAGE_MODELS.narration },
    jobId: deck.id,
    narrationConcurrency: 4,
  };
}
