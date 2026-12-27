// Reads the `plan` command's arguments:
//   plan <folder> (--preview | --stand-in | --confirm-cost <digest>)
//        [--annotate-model <id>] [--outline-model <id>] [--narration-model <id>] [--no-tracking]
import { parseArgs } from 'node:util';
import { PRICE_TABLE } from '../../orchestrator/gateway/model-prices.ts';

export const PLAN_USAGE_LINE =
  'npm run cli -- plan <folder> (--preview | --stand-in | --confirm-cost <digest>) ' +
  '[--annotate-model <id>] [--outline-model <id>] [--narration-model <id>] [--no-tracking]';

export type PlanMode = { kind: 'preview' } | { kind: 'stand-in' } | { kind: 'confirm-cost'; digest: string };

// A model flag the person passed; a stage without one keeps its default model.
export interface ModelChoices {
  annotate?: string;
  outline?: string;
  narration?: string;
}

export interface PlanArguments {
  // The folder step 1 wrote: deck.json is read from it, and the plan files go into it.
  folder: string;
  mode: PlanMode;
  models: ModelChoices;
  // Turns tracking off for this one run.
  noTracking: boolean;
}

// Returns null for anything that is not exactly one folder and exactly one mode.
export function parsePlanArguments(argv: string[]): PlanArguments | null {
  const [command, ...rest] = argv;
  if (command !== 'plan') {
    return null;
  }

  let parsed;
  try {
    parsed = parseArgs({
      args: rest,
      allowPositionals: true,
      options: {
        preview: { type: 'boolean' },
        'stand-in': { type: 'boolean' },
        'confirm-cost': { type: 'string' },
        'annotate-model': { type: 'string' },
        'outline-model': { type: 'string' },
        'narration-model': { type: 'string' },
        'no-tracking': { type: 'boolean' },
      },
    });
  } catch {
    // parseArgs throws on an unknown option or a missing option value.
    return null;
  }

  const folder = parsed.positionals[0];
  // A blank folder (often an unset shell variable) would mean the current folder.
  const hasOneFolder = parsed.positionals.length === 1 && folder !== undefined && folder.trim() !== '';
  if (!hasOneFolder) {
    return null;
  }

  const modesGiven: PlanMode[] = [];
  if (parsed.values.preview === true) modesGiven.push({ kind: 'preview' });
  if (parsed.values['stand-in'] === true) modesGiven.push({ kind: 'stand-in' });
  const digest = parsed.values['confirm-cost'];
  if (digest !== undefined) modesGiven.push({ kind: 'confirm-cost', digest });
  const mode = modesGiven[0];
  if (modesGiven.length !== 1 || mode === undefined) {
    return null;
  }

  const models: ModelChoices = {
    annotate: parsed.values['annotate-model'],
    outline: parsed.values['outline-model'],
    narration: parsed.values['narration-model'],
  };
  return { folder, mode, models, noTracking: parsed.values['no-tracking'] === true };
}

// The first model the person named that has no price, or null when all are priced.
// A model with no price could not be bounded by the preview, so it is refused first.
export function firstUnpricedModel(models: ModelChoices): string | null {
  const named = [models.annotate, models.outline, models.narration].filter((model) => model !== undefined);
  // `Object.hasOwn` so that a name like "constructor" is not found on the prototype.
  const unpriced = named.find((model) => !Object.hasOwn(PRICE_TABLE.models, model));
  return unpriced ?? null;
}
