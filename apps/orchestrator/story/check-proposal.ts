// The first check of a proposed story, by comparing text: is every quote really in the passage it
// names, are a statement's numbers in its quotes, and does every text fit on a slide? What fails
// is named, so that the writer can be asked once more; what still fails is left out.
import { UNSUPPORTED_CHARACTER } from '../../../packages/contracts/src/brief.ts';
import { describeCharacter, printableLine } from '../../../packages/contracts/src/printable-text.ts';
import type { Passage } from '../../../packages/contracts/src/source-material.ts';
import {
  MAX_HEADING_CHARACTERS,
  MAX_QUOTE_CHARACTERS,
  MAX_STATEMENTS,
  MAX_STATEMENT_CHARACTERS,
  MAX_TITLE_CHARACTERS,
} from '../../../packages/contracts/src/story.ts';
import type { DroppedText, DropReason, Quote } from '../../../packages/contracts/src/story.ts';
import { fitsAsHeading, fitsAsPoint, fitsAsTitle, undrawableInAPoint } from '../../../packages/render/src/slide/layout.ts';
import { findQuote, onOneLine } from './find-quote.ts';
import { numbersNotIn } from './numbers-in-text.ts';
import { shortened } from './short-text.ts';
import { MAX_PROPOSED_POINTS, MAX_PROPOSED_QUOTES } from './story-limits.ts';
import type { StoryProposeReply } from './story-prompts.ts';

export interface CheckedStatement {
  text: string;
  quotes: Quote[];
}

export interface CheckedPoint {
  heading: string;
  statements: CheckedStatement[];
}

export interface CheckedProposal {
  // Null when the proposed title cannot be used.
  title: string | null;
  points: CheckedPoint[];
  problems: DroppedText[];
}

type SlideText = 'title' | 'heading' | 'statement';
const SLIDE_TEXTS: Readonly<Record<SlideText, { maxCharacters: number; fits: (text: string) => boolean }>> = {
  title: { maxCharacters: MAX_TITLE_CHARACTERS, fits: fitsAsTitle },
  heading: { maxCharacters: MAX_HEADING_CHARACTERS, fits: fitsAsHeading },
  statement: { maxCharacters: MAX_STATEMENT_CHARACTERS, fits: fitsAsPoint },
};

// Why the text cannot stand on a slide, as the end of a sentence, or null when it can.
export function slideTextProblem(kind: SlideText, text: string): string | null {
  const { maxCharacters, fits } = SLIDE_TEXTS[kind];
  if (text.trim() === '') {
    return 'is empty';
  }
  if (text.length > maxCharacters) {
    return `has ${text.length} characters, and at most ${maxCharacters} fit`;
  }
  const missing = [...new Set([...(UNSUPPORTED_CHARACTER.exec(text) ?? []), ...undrawableInAPoint(text)])];
  if (missing.length > 0) {
    return `uses a sign that the slides cannot draw (${missing.slice(0, 3).map(describeCharacter).join(', ')})`;
  }
  return fits(text) ? null : 'is too wide for its place on the slide';
}

export function droppedText(text: string, reason: DropReason, explanation: string): DroppedText {
  const shown = printableLine(onOneLine(text), { maxLength: 200 });
  return { text: shortened(shown, 400) || '(empty)', reason, explanation: shortened(explanation, 500) };
}

// A statement that is fine, and goes because its point does. The person should know of it.
export function lostWithHeading(statement: CheckedStatement): DroppedText {
  return droppedText(statement.text, 'cannot_be_shown', 'It is supported, but the heading above it is not, so the whole point was taken out.');
}

export function checkProposal(reply: StoryProposeReply, passages: readonly Passage[]): CheckedProposal {
  const passageById = new Map(passages.map((passage) => [passage.id, passage]));
  const problems: DroppedText[] = [];
  const points: CheckedPoint[] = [];
  for (const proposed of reply.points) {
    const point = checkPoint(proposed, passageById, problems);
    if (point === null) {
      continue;
    }
    if (points.length === MAX_PROPOSED_POINTS) {
      problems.push(droppedText(point.heading, 'cannot_be_shown', `The story already has ${MAX_PROPOSED_POINTS} points.`));
      continue;
    }
    points.push(point);
  }
  const title = onOneLine(reply.title);
  const titleProblem = headingProblem('title', title, points.flatMap((point) => point.statements));
  if (titleProblem !== null) {
    problems.push(titleProblem);
  }
  return { title: titleProblem === null ? title : null, points, problems };
}

function checkPoint(
  proposed: StoryProposeReply['points'][number],
  passageById: ReadonlyMap<string, Passage>,
  problems: DroppedText[],
): CheckedPoint | null {
  const heading = onOneLine(proposed.heading);
  const statements: CheckedStatement[] = [];
  for (const { text: rawText, quotes } of proposed.statements) {
    const text = onOneLine(rawText);
    const checked = checkStatement(text, quotes, passageById);
    if ('reason' in checked) {
      problems.push(checked);
    } else if (statements.length === MAX_STATEMENTS) {
      problems.push(droppedText(text, 'cannot_be_shown', `A point has room for ${MAX_STATEMENTS} statements.`));
    } else {
      statements.push(checked);
    }
  }
  if (statements.length === 0) {
    // Its statements were named above; a point without any was never one.
    return null;
  }
  const problem = headingProblem('heading', heading, statements);
  if (problem !== null) {
    problems.push(problem, ...statements.map(lostWithHeading));
    return null;
  }
  return { heading, statements };
}

function checkStatement(
  text: string,
  proposedQuotes: readonly { passage_id: string; quote: string }[],
  passageById: ReadonlyMap<string, Passage>,
): CheckedStatement | DroppedText {
  const slideProblem = slideTextProblem('statement', text);
  if (slideProblem !== null) {
    return droppedText(text, 'cannot_be_shown', `The statement ${slideProblem}.`);
  }
  if (proposedQuotes.length === 0) {
    return droppedText(text, 'quote_not_found', 'It has no quote from the source.');
  }
  const quotes: Quote[] = [];
  for (const { passage_id: passageId, quote } of proposedQuotes.slice(0, MAX_PROPOSED_QUOTES)) {
    const passage = passageById.get(passageId);
    const found = passage === undefined ? null : findQuote(quote, passage.text);
    if (passage === undefined || found === null) {
      // One false quote is enough: nobody can tell which part of the statement leans on it.
      const shownQuote = printableLine(onOneLine(quote), { maxLength: 150 });
      return droppedText(text, 'quote_not_found', `These words are not in passage ${printableLine(passageId, { maxLength: 40 })}: "${shownQuote}".`);
    }
    if (found.length > MAX_QUOTE_CHARACTERS) {
      return droppedText(text, 'quote_not_found', `Its quote has ${found.length} characters, and at most ${MAX_QUOTE_CHARACTERS} are allowed.`);
    }
    quotes.push({ passage_id: passage.id, text: found, source: passage.source, ...(passage.url === undefined ? {} : { url: passage.url }) });
  }
  const missingNumbers = numbersNotIn(text, quotes.map((quote) => quote.text));
  return missingNumbers.length > 0 ? droppedText(text, 'number_not_in_quote', numberExplanation(missingNumbers)) : { text, quotes };
}

function headingProblem(kind: 'title' | 'heading', text: string, statements: readonly CheckedStatement[]): DroppedText | null {
  const slideProblem = slideTextProblem(kind, text);
  if (slideProblem !== null) {
    return droppedText(text, 'cannot_be_shown', `The ${kind} ${slideProblem}.`);
  }
  return numberProblem(text, statements);
}

// A heading or title may use the numbers that the quotes of its statements give, and no other.
export function numberProblem(text: string, statements: readonly CheckedStatement[]): DroppedText | null {
  const missingNumbers = numbersNotIn(text, quoteTexts(statements));
  return missingNumbers.length > 0 ? droppedText(text, 'number_not_in_quote', numberExplanation(missingNumbers)) : null;
}

export function numberExplanation(missingNumbers: readonly string[]): string {
  const isOne = missingNumbers.length === 1;
  return `The ${isOne ? 'number' : 'numbers'} ${missingNumbers.slice(0, 5).join(', ')} ${isOne ? 'is' : 'are'} not in its quotes.`;
}

function quoteTexts(statements: readonly CheckedStatement[]): string[] {
  return statements.flatMap((statement) => statement.quotes.map((quote) => quote.text));
}
