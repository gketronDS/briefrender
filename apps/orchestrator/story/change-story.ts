// What a person can do with a proposed story before they approve it: take a point or statement
// out, move a point, and put a text in their own words. Pure: the caller reads and writes the file.
//
// A reworded text is marked as the person's. Its quotes stay, so a later reader can see where it
// started, and the brief names the person as its source too (story-to-brief.ts).
import { quoted } from '../../../packages/contracts/src/printable-text.ts';
import type { Statement, Story, StoryPoint } from '../../../packages/contracts/src/story.ts';
import { numberExplanation, slideTextProblem } from './check-proposal.ts';
import { onOneLine } from './find-quote.ts';
import { numbersNotIn } from './numbers-in-text.ts';
import { StoryError } from './story-error.ts';

export type StoryChange =
  | { kind: 'remove_point'; point_id: string }
  | { kind: 'remove_statement'; statement_id: string }
  // `to` is the position the point will have, counted from 0.
  | { kind: 'move_point'; point_id: string; to: number }
  | { kind: 'reword_title'; text: string }
  | { kind: 'reword_heading'; point_id: string; text: string }
  | { kind: 'reword_statement'; statement_id: string; text: string };

// All changes or none: a change that cannot be made throws and the given story is untouched.
export function changeStory(story: Story, changes: readonly StoryChange[]): Story {
  const changed = structuredClone(story);
  for (const change of changes) {
    applyChange(changed, change);
  }
  changed.revision = story.revision + 1;
  changed.approved = false;
  changed.changed_by_person = true;
  return changed;
}

function applyChange(story: Story, change: StoryChange): void {
  switch (change.kind) {
    case 'remove_point':
      findPoint(story, change.point_id);
      removePoint(story, change.point_id);
      return;
    case 'remove_statement': {
      const { point, statement } = findStatement(story, change.statement_id);
      if (point.statements.length === 1) {
        removePoint(story, point.id);
      } else {
        point.statements = point.statements.filter((other) => other !== statement);
      }
      return;
    }
    case 'move_point': {
      const point = findPoint(story, change.point_id);
      if (!Number.isInteger(change.to) || change.to < 0 || change.to >= story.points.length) {
        throw cannotChange(`a story with ${story.points.length} points has no position ${change.to}`);
      }
      const others = story.points.filter((other) => other !== point);
      story.points = [...others.slice(0, change.to), point, ...others.slice(change.to)];
      return;
    }
    case 'reword_title':
      story.title_own_words ||= story.title !== onOneLine(change.text);
      story.title = usableText('title', change.text);
      return;
    case 'reword_heading': {
      const point = findPoint(story, change.point_id);
      point.heading_own_words ||= point.heading !== onOneLine(change.text);
      point.heading = usableText('heading', change.text);
      return;
    }
    case 'reword_statement': {
      const { statement } = findStatement(story, change.statement_id);
      statement.own_words ||= statement.text !== onOneLine(change.text);
      statement.text = usableText('statement', change.text);
    }
  }
}

function removePoint(story: Story, pointId: string): void {
  if (story.points.length === 1) {
    throw cannotChange('the last point of a story cannot be removed');
  }
  story.points = story.points.filter((point) => point.id !== pointId);
}

function usableText(kind: 'title' | 'heading' | 'statement', rawText: string): string {
  const text = onOneLine(rawText);
  const problem = slideTextProblem(kind, text);
  if (problem !== null) {
    throw cannotChange(`the new ${kind} ${problem}`);
  }
  return text;
}

function findPoint(story: Story, pointId: string): StoryPoint {
  const point = story.points.find((candidate) => candidate.id === pointId);
  if (point === undefined) {
    throw cannotChange(`it has no point ${quoted(pointId)}`);
  }
  return point;
}

function findStatement(story: Story, statementId: string): { point: StoryPoint; statement: Statement } {
  for (const point of story.points) {
    const statement = point.statements.find((candidate) => candidate.id === statementId);
    if (statement !== undefined) {
      return { point, statement };
    }
  }
  throw cannotChange(`it has no statement ${quoted(statementId)}`);
}

function cannotChange(problem: string): StoryError {
  return new StoryError('cannot_change', `The story was not changed: ${problem}.`);
}

export interface StoryWarning {
  // A point id, a statement id or 'title'.
  id: string;
  message: string;
}

// Numbers that no quote gives. The story step lets none through, so these are a person's: they
// may be right, and the person decides.
export function storyWarnings(story: Story): StoryWarning[] {
  const quotesOf = (statements: readonly Statement[]) => statements.flatMap((statement) => statement.quotes.map((quote) => quote.text));
  const texts = [
    { id: 'title', text: story.title, quotes: quotesOf(story.points.flatMap((point) => point.statements)) },
    ...story.points.flatMap((point) => [
      { id: point.id, text: point.heading, quotes: quotesOf(point.statements) },
      ...point.statements.map((statement) => ({ id: statement.id, text: statement.text, quotes: quotesOf([statement]) })),
    ]),
  ];
  return texts.flatMap(({ id, text, quotes }) => {
    const missing = numbersNotIn(text, quotes);
    return missing.length === 0 ? [] : [{ id, message: numberExplanation(missing) }];
  });
}
