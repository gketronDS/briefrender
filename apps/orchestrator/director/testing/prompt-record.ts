// Compares today's prompts with the record of released ones (../released-prompts.ts), so a
// prompt's words cannot change without a new version. prompt-record.test.ts runs it.
// How to change a prompt: docs/changing-a-prompt.md.
import { sha256Hex } from '../../gateway/model-gateway.ts';
import {
  CHART_ONELINER_PROMPT_ID,
  CHART_ONELINER_PROMPT_TEMPLATE,
  CHART_ONELINER_PROMPT_VERSION,
} from '../annotate-chart.ts';
import { TABLE_SUMMARY_PROMPT_ID, TABLE_SUMMARY_PROMPT_TEMPLATE, TABLE_SUMMARY_PROMPT_VERSION } from '../annotate.ts';
import {
  NARRATION_PROMPT_ID,
  NARRATION_PROMPT_TEMPLATE,
  NARRATION_PROMPT_VERSION,
  NARRATION_RETRY_SUFFIX_TEMPLATE,
  NARRATION_VIEWER_TEMPLATE,
} from '../narrate.ts';
import { OUTLINE_PROMPT_ID, OUTLINE_PROMPT_TEMPLATE, OUTLINE_PROMPT_VERSION, OUTLINE_VIEWER_TEMPLATE } from '../outline.ts';
import { AUDIENCE_WORDS } from '../viewer.ts';
import { STORY_PROMPTS } from '../../story/story-prompts.ts';
import type { ReleasedPrompt } from '../released-prompts.ts';

export interface PromptWords {
  id: string;
  version: string;
  // The prompt's templates: the prompt, then the texts that can follow it. The first ones stay in
  // the order of original-prompts.ts, which todays-wording.ts relies on.
  templates: readonly string[];
}

export const CURRENT_PROMPTS: readonly PromptWords[] = [
  { id: CHART_ONELINER_PROMPT_ID, version: CHART_ONELINER_PROMPT_VERSION, templates: [CHART_ONELINER_PROMPT_TEMPLATE] },
  { id: TABLE_SUMMARY_PROMPT_ID, version: TABLE_SUMMARY_PROMPT_VERSION, templates: [TABLE_SUMMARY_PROMPT_TEMPLATE] },
  { id: OUTLINE_PROMPT_ID, version: OUTLINE_PROMPT_VERSION, templates: [OUTLINE_PROMPT_TEMPLATE, OUTLINE_VIEWER_TEMPLATE, ...AUDIENCE_WORDS] },
  {
    id: NARRATION_PROMPT_ID,
    version: NARRATION_PROMPT_VERSION,
    templates: [NARRATION_PROMPT_TEMPLATE, NARRATION_RETRY_SUFFIX_TEMPLATE, NARRATION_VIEWER_TEMPLATE, ...AUDIENCE_WORDS],
  },
  ...STORY_PROMPTS,
];

// The templates are joined with a character no prompt has, so moving words from the end of
// one template to the start of the next also changes the hash.
export function promptSha256(prompt: PromptWords): string {
  return sha256Hex(prompt.templates.join('\u0000'));
}

function recordLine(prompt: PromptWords, version: string): string {
  return `{ id: '${prompt.id}', version: '${version}', sha256: '${promptSha256(prompt)}' },`;
}

// One sentence saying what to do, or null when the prompt is recorded with these words.
function promptProblem(prompt: PromptWords, record: readonly ReleasedPrompt[]): string | null {
  const recordedVersions = record.filter((entry) => entry.id === prompt.id);
  const recordedVersion = recordedVersions.find((entry) => entry.version === prompt.version);
  if (recordedVersion === undefined) {
    return (
      `Prompt ${prompt.id} version ${prompt.version} is not in the record: ` +
      `add this line at the end of released-prompts.ts and keep the old ones: ${recordLine(prompt, prompt.version)}`
    );
  }
  if (recordedVersion.sha256 === promptSha256(prompt)) {
    return null;
  }
  const isLatestVersion = recordedVersions.at(-1) === recordedVersion;
  if (isLatestVersion) {
    return (
      `The words of prompt ${prompt.id} changed but its version is still ${prompt.version}: ` +
      `give it a new version next to its words, then add this line at the end of released-prompts.ts ` +
      `and keep the old ones: ${recordLine(prompt, '<new version>')}`
    );
  }
  return (
    `Version ${prompt.version} of prompt ${prompt.id} was already released with other words: ` +
    `choose a version that is not in released-prompts.ts yet, or put that version's old words back.`
  );
}

// A version listed twice could mean two different texts.
function repeatedEntryProblems(record: readonly ReleasedPrompt[]): string[] {
  const seen = new Set<string>();
  const problems: string[] = [];
  for (const { id, version } of record) {
    const name = `${id} version ${version}`;
    if (seen.has(name)) {
      problems.push(`Prompt ${name} is in released-prompts.ts twice: keep the older line and give the newer words a new version.`);
    }
    seen.add(name);
  }
  return problems;
}

export function promptRecordProblems(prompts: readonly PromptWords[], record: readonly ReleasedPrompt[]): string[] {
  const promptProblems = prompts.map((prompt) => promptProblem(prompt, record)).filter((problem) => problem !== null);
  return [...promptProblems, ...repeatedEntryProblems(record)];
}
