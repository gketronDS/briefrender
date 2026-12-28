// The Briefrender commands that an experiment can try: how to price each one, how to call it, and
// where it leaves its result and its costs.
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { z } from 'zod';
import { parseDeck } from '../../../packages/contracts/src/deck.ts';
import { STORY_FILE, StoryRequestSchema, parseStory } from '../../../packages/contracts/src/story.ts';
import { parseVideoPlan } from '../../../packages/contracts/src/video-plan.ts';
import { readFolderSource } from '../../cli/src/story-files.ts';
import { DEFAULT_STAGE_MODELS, defaultPlanSettings } from '../director/plan-settings.ts';
import type { StageSettings } from '../director/plan-settings.ts';
import { previewPlanRun } from '../director/preview.ts';
import { previewStory } from '../story/preview-story.ts';
import { defaultStorySettings } from '../story/story-limits.ts';
import type { Step } from './run-record.ts';

export const TriedCommandSchema = z.discriminatedUnion('name', [
  z.strictObject({ name: z.literal('plan') }),
  // The viewer and what they should be able to do afterwards.
  z.strictObject({ name: z.literal('story'), ...StoryRequestSchema.shape }),
]);
export type TriedCommand = z.infer<typeof TriedCommandSchema>;
export type CommandName = TriedCommand['name'];

// What the command's own preview says about one attempt.
export interface CommandPreview {
  digest: string;
  maxRequests: number;
  expectedCostUsd: number;
  maxCostUsd: number;
}

interface CommandFacts {
  // What a failure of this command is put down to.
  step: Step;
  resultFile: string;
  costFile: string;
  // What the viewer would hear or read, piece by piece. Throws when the file is not a result.
  textsOf(result: unknown): string[];
  // The start of the ids of its prompts.
  promptPrefixes: string[];
  models(): Record<string, StageSettings>;
}

export const COMMAND_FACTS: Record<CommandName, CommandFacts> = {
  plan: {
    step: 'plan',
    resultFile: 'plan.json',
    costFile: 'plan-cost.json',
    textsOf: (result) => parseVideoPlan(result).scenes.map((scene) => scene.narration.text),
    promptPrefixes: ['annotate.', 'plan.'],
    models: () => ({ ...DEFAULT_STAGE_MODELS }),
  },
  story: {
    step: 'pick_evidence',
    resultFile: STORY_FILE,
    costFile: 'story-cost.json',
    textsOf: storyTexts,
    promptPrefixes: ['story.'],
    models: () => ({ ...defaultStorySettings() }),
  },
};

// The title, then one text for each point.
function storyTexts(result: unknown): string[] {
  const reading = parseStory(result);
  if (reading.status === 'refused') {
    throw new Error(reading.reason);
  }
  const { title, points } = reading.story;
  return [`${title}.`, ...points.map((point) => `${point.heading}: ${point.statements.map((statement) => statement.text).join(' ')}`)];
}

// Sends nothing. Throws when the command would refuse this folder.
export async function previewCommand(command: TriedCommand, folder: string): Promise<CommandPreview> {
  if (command.name === 'plan') {
    const deck = parseDeck(JSON.parse(await readFile(join(folder, 'deck.json'), 'utf8')));
    return previewPlanRun(deck, defaultPlanSettings(deck));
  }
  const source = await readFolderSource(folder);
  if ('status' in source) {
    throw new Error(source.message);
  }
  const { audience, outcome } = command;
  return previewStory(source.material, { audience, outcome }, defaultStorySettings());
}

// `digest`: of the approved price of this attempt, or null for a free rehearsal.
export function commandLine(command: TriedCommand, folder: string, digest: string | null): string[] {
  const mode = digest === null ? ['--stand-in'] : ['--confirm-cost', digest];
  // With '=', because an outcome may start with a dash.
  const request = command.name === 'story' ? [`--audience=${command.audience}`, `--outcome=${command.outcome}`] : [];
  return [command.name, folder, ...request, ...mode];
}
