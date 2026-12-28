// An approved story -> the brief that `brief`, `plan` and `render` already take: a title slide and
// one slide for each point. A slide's statement cites the source's own words as its facts.
import { BRIEF_SCHEMA_VERSION, parseBrief } from '../../../packages/contracts/src/brief.ts';
import type { Brief, BriefSlide, Fact } from '../../../packages/contracts/src/brief.ts';
import type { Statement, Story } from '../../../packages/contracts/src/story.ts';
import { StoryError } from './story-error.ts';

// Who stands behind a text that the source does not say in these words.
const PERSON = 'the person who approved this story';

export function storyToBrief(story: Story): Brief {
  const facts: Fact[] = [];
  const slides: BriefSlide[] = [{ kind: 'title', heading: story.title }];
  for (const point of story.points) {
    const points = point.statements.map((statement) => {
      const statementFacts = factsOf(statement);
      facts.push(...statementFacts);
      return { text: statement.text, fact_ids: statementFacts.map((fact) => fact.id) };
    });
    slides.push({ kind: 'points', heading: point.heading, points });
  }
  const reading = parseBrief({ schema_version: BRIEF_SCHEMA_VERSION, title: story.title, viewer: story.request, facts, slides });
  if (reading.status === 'refused') {
    throw new StoryError('cannot_be_a_brief', `The story cannot become a brief: ${reading.issues[0]?.message ?? 'its shape is wrong.'}`);
  }
  return reading.brief;
}

function factsOf(statement: Statement): Fact[] {
  const quotes = statement.quotes.map((quote, index): Fact => ({ id: `f_${statement.id}_${index + 1}`, statement: quote.text, source: quote.source }));
  const ownWords: Fact = { id: `f_${statement.id}_own`, statement: statement.text, source: { kind: 'statement', by: PERSON } };
  return statement.own_words ? [ownWords, ...quotes] : quotes;
}
