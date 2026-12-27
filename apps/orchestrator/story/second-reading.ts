// The second check of a proposed story: a model reads each text beside its quotes and says whether
// they prove it. Comparing text cannot find a missing "only if" or a cause that nobody claimed.
// A text without a clear yes is left out. This lowers the risk; the person still approves.
import { onOneLine } from './find-quote.ts';
import type { DroppedText } from '../../../packages/contracts/src/story.ts';
import type { Passage } from '../../../packages/contracts/src/source-material.ts';
import { printableLine } from '../../../packages/contracts/src/printable-text.ts';
import { neutralizePromptTags } from '../director/prompt-safety.ts';
import { fillPromptTemplate } from '../director/python-text.ts';
import type { StageSettings } from '../director/plan-settings.ts';
import type { JsonRequest, ModelGateway } from '../gateway/model-gateway.ts';
import { droppedText } from './check-proposal.ts';
import type { CheckedPoint, CheckedProposal, CheckedStatement } from './check-proposal.ts';
import { MAX_CLAIMS_BYTES, byteLength } from './story-limits.ts';
import { STORY_CHECK_PROMPT_TEMPLATE, StoryCheckReplySchema } from './story-prompts.ts';
import type { StoryCheckReply } from './story-prompts.ts';

const TITLE_ID = 'title';
// On each side of a quote: enough for the sentence before and after it.
const SURROUNDING_CHARACTERS = 200;

export function pointId(index: number): string {
  return `s${index + 1}`;
}

export function statementId(pointIndex: number, index: number): string {
  return `${pointId(pointIndex)}_${index + 1}`;
}

function checkRequest(proposal: CheckedProposal, passages: readonly Passage[], settings: StageSettings): JsonRequest<StoryCheckReply> {
  const withSurroundings = claimsBlock(proposal, passages);
  // Only a story in a script with long characters gets here with too much; its quotes alone fit.
  const isSmallEnough = byteLength(withSurroundings) <= MAX_CLAIMS_BYTES;
  return checkRequestFor(isSmallEnough ? withSurroundings : claimsBlock(proposal, []), settings);
}

// Exported for the preview, which prices the largest one.
export function checkRequestFor(claims: string, settings: StageSettings): JsonRequest<StoryCheckReply> {
  return {
    stage: 'story.check',
    label: 'check',
    model: settings.model,
    maxTokens: settings.maxTokens,
    prompt: fillPromptTemplate(STORY_CHECK_PROMPT_TEMPLATE, { claims }),
    schemaName: 'StoryCheckResponse',
    schema: StoryCheckReplySchema,
  };
}

// The proposal without the texts that the reader did not clearly accept.
export async function readAgain(
  proposal: CheckedProposal,
  passages: readonly Passage[],
  gateway: ModelGateway,
  settings: StageSettings,
): Promise<CheckedProposal> {
  const reply = await gateway.sendJson(checkRequest(proposal, passages, settings));
  return withoutUnsupported(proposal, reply.value);
}

function withoutUnsupported(proposal: CheckedProposal, reply: StoryCheckReply): CheckedProposal {
  const problems: DroppedText[] = [...proposal.problems];
  const isSupported = (id: string, text: string): boolean => {
    const verdicts = reply.verdicts.filter((verdict) => verdict.claim_id === id);
    if (verdicts.length > 0 && verdicts.every((verdict) => verdict.supported)) {
      return true;
    }
    const said = printableLine(onOneLine(verdicts.find((verdict) => !verdict.supported)?.reason ?? ''), { maxLength: 300 });
    problems.push(droppedText(text, 'not_supported', said || 'The second reading gave no answer for it.'));
    return false;
  };
  const points = proposal.points.flatMap((point, pointIndex): CheckedPoint[] => {
    const statements = point.statements.filter((statement, index) => isSupported(statementId(pointIndex, index), statement.text));
    return statements.length > 0 && isSupported(pointId(pointIndex), point.heading) ? [{ ...point, statements }] : [];
  });
  const title = proposal.title !== null && isSupported(TITLE_ID, proposal.title) ? proposal.title : null;
  return { title, points, problems };
}

function claimsBlock(proposal: CheckedProposal, passages: readonly Passage[]): string {
  const points = proposal.points.flatMap((point, pointIndex) => [
    claimTag(pointId(pointIndex), 'heading', point.heading, ''),
    ...point.statements.map((statement, index) => {
      return claimTag(statementId(pointIndex, index), 'statement', statement.text, quoteTags(statement, passages));
    }),
  ]);
  return [...(proposal.title === null ? [] : [claimTag(TITLE_ID, 'title', proposal.title, '')]), ...points].join('\n');
}

function claimTag(id: string, kind: string, text: string, proof: string): string {
  return `<claim id="${id}" kind="${kind}">\n${neutralizePromptTags(text)}\n${proof}</claim>`;
}

function quoteTags(statement: CheckedStatement, passages: readonly Passage[]): string {
  return statement.quotes
    .map((quote) => {
      const passage = passages.find((candidate) => candidate.id === quote.passage_id);
      const around = passage === undefined ? '' : surroundings(quote.text, passage);
      const tag = `<quote>${neutralizePromptTags(quote.text)}</quote>\n`;
      return around === '' ? tag : `${tag}<surroundings>${neutralizePromptTags(around)}</surroundings>\n`;
    })
    .join('');
}

function surroundings(quote: string, passage: Passage): string {
  const text = onOneLine(passage.text);
  const start = text.indexOf(quote);
  const before = [...text.slice(0, Math.max(0, start))].slice(-SURROUNDING_CHARACTERS).join('');
  const after = [...text.slice(start + quote.length)].slice(0, SURROUNDING_CHARACTERS).join('');
  return before === '' && after === '' ? '' : `${before}[the quote]${after}`;
}
