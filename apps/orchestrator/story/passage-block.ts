// Passages as the prompts carry them, and the choice of passages when a source is too long to be
// read in one request.
import { placeOfSource } from '../../../packages/contracts/src/story.ts';
import type { StoryRequest } from '../../../packages/contracts/src/story.ts';
import type { Passage } from '../../../packages/contracts/src/source-material.ts';
import { neutralizePromptTags } from '../director/prompt-safety.ts';
import { fillPromptTemplate } from '../director/python-text.ts';
import { AUDIENCE_DESCRIPTIONS } from '../director/viewer.ts';
import type { StageSettings } from '../director/plan-settings.ts';
import type { JsonRequest, ModelGateway } from '../gateway/model-gateway.ts';
import { MAX_MATERIAL_BYTES, MAX_SELECTED_PASSAGES, byteLength } from './story-limits.ts';
import { STORY_SELECT_PROMPT_ID, STORY_SELECT_PROMPT_TEMPLATE, STORY_SELECT_PROMPT_VERSION, StorySelectReplySchema } from './story-prompts.ts';

// A heading or path inside a tag's attribute cannot end the attribute or the tag.
function attributeText(text: string): string {
  return text.replace(/["<>\s]+/g, ' ').trim();
}

export function passageBlock(passage: Passage): string {
  const section = passage.section.length === 0 ? '' : ` section="${attributeText(passage.section.join(' / '))}"`;
  const place = attributeText(placeOfSource(passage.source));
  return `<passage id="${passage.id}" kind="${passage.kind}" place="${place}"${section}>\n${neutralizePromptTags(passage.text)}\n</passage>`;
}

export function passagesBlock(passages: readonly Passage[]): string {
  return passages.map(passageBlock).join('\n');
}

// Reading order kept, each part as full as it can be.
export function partsThatFit(passages: readonly Passage[], maxBytes: number = MAX_MATERIAL_BYTES): Passage[][] {
  const parts: Passage[][] = [];
  let usedBytes = Number.POSITIVE_INFINITY;
  for (const passage of passages) {
    const bytes = byteLength(passageBlock(passage)) + 1;
    if (usedBytes + bytes > maxBytes) {
      parts.push([]);
      usedBytes = 0;
    }
    parts.at(-1)?.push(passage);
    usedBytes += bytes;
  }
  return parts;
}

export function selectRequests(
  parts: readonly Passage[][],
  request: StoryRequest,
  settings: StageSettings,
): JsonRequest<{ passage_ids: string[] }>[] {
  return parts.map((part, index) => ({
    stage: 'story.select',
    label: `part ${index + 1}`,
    promptTemplate: { id: STORY_SELECT_PROMPT_ID, version: STORY_SELECT_PROMPT_VERSION },
    model: settings.model,
    maxTokens: settings.maxTokens,
    prompt: fillPromptTemplate(STORY_SELECT_PROMPT_TEMPLATE, {
      part: String(index + 1),
      part_count: String(parts.length),
      audience: AUDIENCE_DESCRIPTIONS[request.audience],
      outcome: neutralizePromptTags(request.outcome),
      passages: passagesBlock(part),
      max_passages: String(MAX_SELECTED_PASSAGES),
    }),
    schemaName: 'StorySelectResponse',
    schema: StorySelectReplySchema,
  }));
}

// The passages that the story is written from: all of them when they fit, else those that the
// model picks from each part, in reading order.
export async function choosePassages(
  passages: readonly Passage[],
  request: StoryRequest,
  gateway: ModelGateway,
  settings: StageSettings,
): Promise<Passage[]> {
  const parts = partsThatFit(passages);
  const [onlyPart] = parts;
  if (parts.length === 1 && onlyPart !== undefined) {
    return onlyPart;
  }
  const picks: Passage[][] = [];
  // One after another, so that a run that is stopped has not already sent the rest.
  for (const [index, selectRequest] of selectRequests(parts, request, settings).entries()) {
    const reply = await gateway.sendJson(selectRequest);
    const part = parts[index] ?? [];
    const pickedIds = [...new Set(reply.value.passage_ids)].slice(0, MAX_SELECTED_PASSAGES);
    picks.push(pickedIds.flatMap((id) => part.find((passage) => passage.id === id) ?? []));
  }
  const chosen = fairShare(picks);
  // Nothing was picked: the start of a source says best what it is.
  return chosen.size === 0 ? (onlyPart ?? []) : passages.filter((passage) => chosen.has(passage));
}

// First the best pick of every part, then the second best, until the room is used.
function fairShare(picks: readonly Passage[][]): ReadonlySet<Passage> {
  const chosen = new Set<Passage>();
  const longest = Math.max(0, ...picks.map((part) => part.length));
  let usedBytes = 0;
  for (let rank = 0; rank < longest; rank += 1) {
    for (const passage of picks.flatMap((part) => part[rank] ?? [])) {
      const bytes = byteLength(passageBlock(passage)) + 1;
      if (usedBytes + bytes <= MAX_MATERIAL_BYTES) {
        chosen.add(passage);
        usedBytes += bytes;
      }
    }
  }
  return chosen;
}
