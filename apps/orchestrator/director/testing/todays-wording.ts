// The recorded reference runs hold whole prompts, written with the first version of each
// prompt's words. This file turns such a prompt into the one the reference would have sent
// with today's words: it finds the values the reference filled in (deck text, evidence,
// video length, word budget, ...) and fills them into today's template. The parity tests
// then compare every value our code computes, and a change of words alone does not fail them.
// While a prompt still has its first version, the result is the recorded prompt itself.
import { fillPromptTemplate } from '../python-text.ts';
import { ORIGINAL_PROMPTS } from './original-prompts.ts';
import { CURRENT_PROMPTS } from './prompt-record.ts';
import type { PromptWords } from './prompt-record.ts';
import type { ReferenceRun } from './reference-runs.ts';

const TEMPLATE_FIELD = /\{([a-z_]+)\}/g;

export function templateFields(template: string): string[] {
  return [...template.matchAll(TEMPLATE_FIELD)].map((match) => match[1] as string);
}

function escapedForPattern(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

// Matches a whole prompt made from the template; each field is a named group.
function filledTemplatePattern(template: string): RegExp {
  // split() with one group gives: text, field name, text, field name, ..., text.
  const parts = template.split(TEMPLATE_FIELD);
  const patternParts = parts.map((part, index) => (index % 2 === 0 ? escapedForPattern(part) : `(?<${part}>[\\s\\S]*?)`));
  return new RegExp(`^${patternParts.join('')}$`);
}

// One way a prompt is sent: its original template and today's.
interface PromptForm {
  originalPattern: RegExp;
  todaysTemplate: string;
}

// The prompt alone and, for narration, the prompt followed by the retry suffix.
function formsOf(original: PromptWords, today: PromptWords): PromptForm[] {
  return original.templates.map((_, lastIndex) => ({
    originalPattern: filledTemplatePattern(original.templates.slice(0, lastIndex + 1).join('')),
    todaysTemplate: today.templates.slice(0, lastIndex + 1).join(''),
  }));
}

function todaysPrompt(original: PromptWords, currentPrompts: readonly PromptWords[]): PromptWords {
  const today = currentPrompts.find((prompt) => prompt.id === original.id);
  if (today === undefined) {
    throw new Error(`prompt ${original.id} is not in CURRENT_PROMPTS (testing/prompt-record.ts)`);
  }
  return today;
}

// The outline and narration prompts quote an element's analysis, which names the prompt that
// wrote its summary, as Python prints it: {'id': 'annotate.table_summary', 'version': '1'}.
// A quoted analysis is cut at 400 characters; no recorded one is cut inside this part.
function withTodaysVersions(text: string, currentPrompts: readonly PromptWords[]): string {
  let updated = text;
  for (const original of ORIGINAL_PROMPTS) {
    const today = todaysPrompt(original, currentPrompts);
    updated = updated.replaceAll(
      `{'id': '${original.id}', 'version': '${original.version}'}`,
      () => `{'id': '${today.id}', 'version': '${today.version}'}`,
    );
  }
  return updated;
}

// currentPrompts is a parameter only so a test can try other words.
export function promptInTodaysWords(recordedPrompt: string, currentPrompts: readonly PromptWords[] = CURRENT_PROMPTS): string {
  const forms = ORIGINAL_PROMPTS.flatMap((original) => formsOf(original, todaysPrompt(original, currentPrompts)));
  for (const { originalPattern, todaysTemplate } of forms) {
    const values = originalPattern.exec(recordedPrompt)?.groups;
    if (values !== undefined) {
      return withTodaysVersions(fillPromptTemplate(todaysTemplate, values), currentPrompts);
    }
  }
  throw new Error('a recorded prompt was not made from any template in testing/original-prompts.ts');
}

// The part of a recorded deck or plan this file reads and changes.
interface RecordedElements {
  elements: Record<string, { analysis: { summary_prompt?: { id: string; version: string } } | null }>;
}

// Each summary in a recorded deck or plan names the prompt version that wrote it.
function putTodaysVersions(recorded: unknown, currentPrompts: readonly PromptWords[]): void {
  for (const element of Object.values((recorded as RecordedElements).elements)) {
    const summaryPrompt = element.analysis?.summary_prompt;
    const original = ORIGINAL_PROMPTS.find((prompt) => prompt.id === summaryPrompt?.id);
    if (summaryPrompt !== undefined && original !== undefined && summaryPrompt.version === original.version) {
      summaryPrompt.version = todaysPrompt(original, currentPrompts).version;
    }
  }
}

export function runInTodaysWords(recordedRun: ReferenceRun, currentPrompts: readonly PromptWords[] = CURRENT_PROMPTS): ReferenceRun {
  const run = structuredClone(recordedRun);
  for (const call of run.calls) {
    call.prompt = promptInTodaysWords(call.prompt, currentPrompts);
  }
  putTodaysVersions(run.annotated_deck, currentPrompts);
  putTodaysVersions(run.video_plan, currentPrompts);
  return run;
}
