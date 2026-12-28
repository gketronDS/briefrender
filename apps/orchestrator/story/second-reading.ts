// The second check of a proposed story: a model reads each text beside its quotes and says whether
// they prove it. Comparing text cannot find a missing "only if" or a cause that nobody claimed.
// A text without a clear yes is left out. This lowers the risk; the person still approves.
import { onOneLine, quotePlaces } from './find-quote.ts';
import type { DroppedText } from '../../../packages/contracts/src/story.ts';
import type { Passage } from '../../../packages/contracts/src/source-material.ts';
import { printableLine } from '../../../packages/contracts/src/printable-text.ts';
import { neutralizePromptTags } from '../director/prompt-safety.ts';
import { fillPromptTemplate } from '../director/python-text.ts';
import type { StageSettings } from '../director/plan-settings.ts';
import type { JsonRequest, ModelGateway } from '../gateway/model-gateway.ts';
import { droppedText, lostWithHeading, numberProblem } from './check-proposal.ts';
import type { CheckedPoint, CheckedProposal, CheckedStatement } from './check-proposal.ts';
import { MAX_CLAIMS_BYTES, byteLength } from './story-limits.ts';
import { STORY_CHECK_PROMPT_ID, STORY_CHECK_PROMPT_TEMPLATE, STORY_CHECK_PROMPT_VERSION, StoryCheckReplySchema } from './story-prompts.ts';
import type { StoryCheckReply } from './story-prompts.ts';

const TITLE_ID = 'title';
// On each side of a quote: enough for the sentence before and after it.
const SURROUNDING_CHARACTERS = 200;
// A short quote can stand in several places, and the condition may be beside any of them.
const MAX_PLACES_SHOWN = 4;

export function pointId(index: number): string {
  return `s${index + 1}`;
}

export function statementId(pointIndex: number, index: number): string {
  return `${pointId(pointIndex)}_${index + 1}`;
}

function checkRequest(proposal: CheckedProposal, passages: readonly Passage[], settings: StageSettings): JsonRequest<StoryCheckReply> {
  // Fewer places when the text would be too long, so that every quote keeps at least one for as
  // long as possible. Without any, the quotes always fit.
  let places = MAX_PLACES_SHOWN;
  while (places > 0 && byteLength(claimsBlock(proposal, passages, places)) > MAX_CLAIMS_BYTES) {
    places -= 1;
  }
  return checkRequestFor(claimsBlock(proposal, passages, places), settings);
}

// Exported for the preview, which prices the largest one.
export function checkRequestFor(claims: string, settings: StageSettings): JsonRequest<StoryCheckReply> {
  return {
    stage: 'story.check',
    label: 'check',
    promptTemplate: { id: STORY_CHECK_PROMPT_ID, version: STORY_CHECK_PROMPT_VERSION },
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
  // A heading or title was read together with statements that may be gone now, so it has to stand
  // without them: none of those that prove it was taken out, and its numbers are still quoted.
  const removedIds = new Set<string>();
  const statementIds = proposal.points.flatMap((point, pointIndex) => point.statements.map((_, index) => statementId(pointIndex, index)));
  // The model may name a whole point. An id that does not exist proves nothing.
  const stillThere = (provingId: string): boolean => {
    const meant = statementIds.filter((known) => known === provingId || known.startsWith(`${provingId}_`));
    return meant.length > 0 && !meant.some((known) => removedIds.has(known));
  };
  const stillStands = (id: string, kind: 'heading' | 'title', text: string, statements: readonly CheckedStatement[]): boolean => {
    if (!isSupported(id, text)) {
      return false;
    }
    const provedBy = reply.verdicts.filter((verdict) => verdict.claim_id === id).flatMap((verdict) => verdict.proved_by);
    const problem = provedBy.some((provingId) => provingId !== id && !stillThere(provingId))
      ? droppedText(text, 'not_supported', `A statement that proved this ${kind} was taken out.`)
      : numberProblem(text, statements);
    if (problem !== null) {
      problems.push(problem);
    }
    return problem === null;
  };

  const points = proposal.points.flatMap((point, pointIndex): CheckedPoint[] => {
    const statements = point.statements.filter((statement, index) => {
      const id = statementId(pointIndex, index);
      const isKept = isSupported(id, statement.text);
      if (!isKept) {
        removedIds.add(id);
      }
      return isKept;
    });
    if (statements.length > 0 && stillStands(pointId(pointIndex), 'heading', point.heading, statements)) {
      return [{ ...point, statements }];
    }
    problems.push(...statements.map(lostWithHeading));
    point.statements.forEach((_, index) => removedIds.add(statementId(pointIndex, index)));
    return [];
  });
  const remaining = points.flatMap((point) => point.statements);
  const title = proposal.title !== null && stillStands(TITLE_ID, 'title', proposal.title, remaining) ? proposal.title : null;
  return { title, points, problems };
}

function claimsBlock(proposal: CheckedProposal, passages: readonly Passage[], places: number): string {
  const points = proposal.points.flatMap((point, pointIndex) => [
    claimTag(pointId(pointIndex), 'heading', point.heading, ''),
    ...point.statements.map((statement, index) => {
      return claimTag(statementId(pointIndex, index), 'statement', statement.text, quoteTags(statement, passages, places));
    }),
  ]);
  return [...(proposal.title === null ? [] : [claimTag(TITLE_ID, 'title', proposal.title, '')]), ...points].join('\n');
}

function claimTag(id: string, kind: string, text: string, proof: string): string {
  return `<claim id="${id}" kind="${kind}">\n${neutralizePromptTags(text)}\n${proof}</claim>`;
}

function quoteTags(statement: CheckedStatement, passages: readonly Passage[], places: number): string {
  return statement.quotes
    .map((quote) => {
      const passage = passages.find((candidate) => candidate.id === quote.passage_id);
      const around = passage === undefined ? [] : surroundings(quote.text, passage, places);
      const tags = around.map((text) => `<surroundings>${neutralizePromptTags(text)}</surroundings>\n`);
      return `<quote>${neutralizePromptTags(quote.text)}</quote>\n${tags.join('')}`;
    })
    .join('');
}

// The words around the first `places` places where the passage holds the quote.
function surroundings(quote: string, passage: Passage, places: number): string[] {
  const text = onOneLine(passage.text);
  return quotePlaces(quote, passage.text)
    .slice(0, places)
    .map(({ start, end }) => {
      const before = [...text.slice(0, start)].slice(-SURROUNDING_CHARACTERS).join('');
      const after = [...text.slice(end)].slice(0, SURROUNDING_CHARACTERS).join('');
      return before === '' && after === '' ? '' : `${before}[the quote]${after}`;
    })
    .filter((around) => around !== '');
}
