// Proposes a story from a source: choose what to read, write about six points with quotes, check
// them, ask once more for what failed, and have what is left read a second time. Only what passes
// every check is in the result; the rest is listed with the reason.
import type { MaterialGap, Passage, SourceMaterial } from '../../../packages/contracts/src/source-material.ts';
import type { DroppedText, Story, StoryPoint, StoryRequest } from '../../../packages/contracts/src/story.ts';
import { UNSUPPORTED_CHARACTER } from '../../../packages/contracts/src/brief.ts';
import { neutralizePromptTags } from '../director/prompt-safety.ts';
import { fillPromptTemplate } from '../director/python-text.ts';
import { AUDIENCE_DESCRIPTIONS } from '../director/viewer.ts';
import type { StageSettings } from '../director/plan-settings.ts';
import type { JsonRequest, ModelGateway } from '../gateway/model-gateway.ts';
import { checkProposal, numberProblem, slideTextProblem } from './check-proposal.ts';
import type { CheckedProposal } from './check-proposal.ts';
import { onOneLine } from './find-quote.ts';
import { choosePassages, passagesBlock } from './passage-block.ts';
import { pointId, readAgain, statementId } from './second-reading.ts';
import { shortened } from './short-text.ts';
import { StoryError } from './story-error.ts';
import { MAX_GAPS_BYTES, MAX_PREVIOUS_STORY_BYTES, MAX_PROBLEMS_BYTES, clippedToBytes } from './story-limits.ts';
import type { StorySettings } from './story-limits.ts';
import {
  STORY_PROPOSE_PROMPT_ID,
  STORY_PROPOSE_PROMPT_TEMPLATE,
  STORY_PROPOSE_PROMPT_VERSION,
  STORY_PROPOSE_RETRY_SUFFIX_TEMPLATE,
  StoryProposeReplySchema,
} from './story-prompts.ts';
import type { StoryProposeReply } from './story-prompts.ts';

// The parts of story.json that come from the source; the rest is about the file.
export type ProposedStory = Pick<Story, 'title' | 'points' | 'left_out' | 'dropped'> & { passagesRead: number };

const MAX_LEFT_OUT = 5;
const FALLBACK_TITLE = 'What this is about';

const SOURCE_KINDS: Readonly<Record<SourceMaterial['kind'], string>> = {
  repository: 'software repository',
  notebook: 'data notebook',
  pdf: 'PDF document',
  deck: 'slide deck',
  document: 'document',
  web_page: 'web page',
};

export async function proposeStory(
  material: SourceMaterial,
  request: StoryRequest,
  gateway: ModelGateway,
  settings: StorySettings,
): Promise<ProposedStory> {
  const passages = await choosePassages(material.passages, request, gateway, settings.select);
  const prompt = proposePrompt(material, request, passagesBlock(passages));
  const firstReply = (await gateway.sendJson(proposeRequest(prompt, settings.propose, false))).value;
  let reply = firstReply;
  let proposal = checkProposal(firstReply, passages);
  if (proposal.problems.length > 0) {
    const retryPrompt = prompt + retrySuffix(firstReply, proposal.problems);
    const secondReply = (await gateway.sendJson(proposeRequest(retryPrompt, settings.propose, true))).value;
    const secondProposal = checkProposal(secondReply, passages);
    // A second try that proves less than the first is not better.
    if (statementCount(secondProposal) >= statementCount(proposal)) {
      reply = secondReply;
      // Asked to repair one statement, a model may spoil a title that was fine.
      const earlierTitle = isTitleProven(proposal.title, secondProposal) ? proposal.title : null;
      proposal = { ...secondProposal, title: secondProposal.title ?? earlierTitle };
    }
  }
  // Without a statement there is nothing to pay a second reading for.
  const checked = proposal.points.length === 0 ? proposal : await readAgain(proposal, passages, gateway, settings.check);
  if (checked.points.length === 0) {
    throw new StoryError('nothing_supported', 'No point could be proven with words from the source, so there is no story. Try another outcome, or a source that says more.');
  }
  return {
    title: checked.title ?? titleFromSource(material.title, checked),
    points: checked.points.map(storyPoint),
    left_out: leftOut(reply),
    dropped: checked.problems.slice(0, 100),
    passagesRead: passages.length,
  };
}

// ── Prompts, also used by the preview ────────────────────────────────────────

export function proposePrompt(material: SourceMaterial, request: StoryRequest, passages: string): string {
  return fillPromptTemplate(STORY_PROPOSE_PROMPT_TEMPLATE, {
    audience: AUDIENCE_DESCRIPTIONS[request.audience],
    outcome: neutralizePromptTags(request.outcome),
    source_kind: SOURCE_KINDS[material.kind],
    source_title: neutralizePromptTags(material.title.replaceAll('"', "'")),
    passages,
    gaps: gapsBlock(material.gaps),
  });
}

export function proposeRequest(prompt: string, settings: StageSettings, isRetry: boolean): JsonRequest<StoryProposeReply> {
  return {
    stage: 'story.propose',
    label: isRetry ? 'story retry' : 'story',
    promptTemplate: { id: STORY_PROPOSE_PROMPT_ID, version: STORY_PROPOSE_PROMPT_VERSION },
    model: settings.model,
    maxTokens: settings.maxTokens,
    prompt,
    schemaName: 'StoryProposeResponse',
    schema: StoryProposeReplySchema,
  };
}

function gapsBlock(gaps: readonly MaterialGap[]): string {
  const lines = gaps.map((gap) => `- ${onOneLine(gap.place)}: ${onOneLine(gap.reason)}`);
  return clippedToBytes(neutralizePromptTags(lines.join('\n') || 'Nothing.'), MAX_GAPS_BYTES);
}

function retrySuffix(reply: StoryProposeReply, problems: readonly DroppedText[]): string {
  return retrySuffixOf(JSON.stringify(reply), problems.map((problem) => `- "${problem.text}": ${problem.explanation}`).join('\n'));
}

export function retrySuffixOf(previousStory: string, problems: string): string {
  return fillPromptTemplate(STORY_PROPOSE_RETRY_SUFFIX_TEMPLATE, {
    previous_story: clippedToBytes(neutralizePromptTags(previousStory), MAX_PREVIOUS_STORY_BYTES),
    problems: clippedToBytes(neutralizePromptTags(problems), MAX_PROBLEMS_BYTES),
  });
}

// ── From the checked proposal to the story ───────────────────────────────────

function statementCount(proposal: CheckedProposal): number {
  return proposal.points.reduce((count, point) => count + point.statements.length, 0);
}

function storyPoint(point: CheckedProposal['points'][number], pointIndex: number): StoryPoint {
  return {
    id: pointId(pointIndex),
    heading: point.heading,
    heading_own_words: false,
    statements: point.statements.map((statement, index) => ({ id: statementId(pointIndex, index), ...statement, own_words: false })),
  };
}

function isTitleProven(title: string | null, proposal: CheckedProposal): boolean {
  return title !== null && numberProblem(title, proposal.points.flatMap((point) => point.statements)) === null;
}

// The source's own title when it can stand on a slide and gives no number without a quote.
function titleFromSource(sourceTitle: string, proposal: CheckedProposal): string {
  const title = shortened(onOneLine(sourceTitle), 60);
  return slideTextProblem('title', title) === null && isTitleProven(title, proposal) ? title : FALLBACK_TITLE;
}

// These go to the person who approves, never into the video, so they are only made safe to show.
function leftOut(reply: StoryProposeReply): Story['left_out'] {
  const shown = (text: string, maxLength: number) => shortened(onOneLine(text).replace(new RegExp(UNSUPPORTED_CHARACTER.source, 'gu'), ''), maxLength);
  return reply.left_out
    .map(({ topic, reason }) => ({ topic: shown(topic, 120), reason: shown(reason, 300) }))
    .filter(({ topic, reason }) => topic.trim() !== '' && reason.trim() !== '')
    .slice(0, MAX_LEFT_OUT);
}
