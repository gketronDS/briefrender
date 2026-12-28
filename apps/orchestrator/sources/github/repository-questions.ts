// The four questions a video about a repository has to answer, and which of them a passage helps
// with. This goes by the words of headings, so it is a guess that puts passages in order. It is
// not a judgement about the repository, and it knows English headings only.
import type { MarkdownBlock } from './markdown-blocks.ts';

export const REPOSITORY_QUESTIONS = ['what_it_does', 'who_it_is_for', 'main_parts', 'how_it_is_used'] as const;
export type RepositoryQuestion = (typeof REPOSITORY_QUESTIONS)[number];

// For people: "nothing in the files that were read says ...".
export const QUESTION_IN_WORDS: Readonly<Record<RepositoryQuestion, string>> = {
  what_it_does: 'what it does',
  who_it_is_for: 'who it is for',
  main_parts: 'what its main parts are',
  how_it_is_used: 'how it is used',
};

// Sections about running the project rather than about the product.
const ABOUT_THE_PROJECT =
  /\b(contribut\w*|licen[cs]\w*|change ?log|release notes|hiring|careers|sponsors?|backers|star history|stargazers|acknowledge?ments?|credits|code of conduct|support|community|security|telemetry|roadmap|table of contents|contents|maintainers?|authors?|citation|citing|tests?|testing|checks|ci|ci\/cd|commit messages?|pull requests?|open source projects using)\b/i;

// The order matters: the first that fits wins, so "How it works" is about the parts.
const HEADING_WORDS: readonly [RepositoryQuestion, RegExp][] = [
  ['who_it_is_for', /\b(who|whom|audience|use cases?|intended users?)\b/i],
  ['main_parts', /\b(architecture|structure|components?|how it works|how does it work|packages|modules|layout|pipeline|services|concepts|under the hood|network overview)\b/i],
  ['how_it_is_used', /\b(install\w*|getting started|get started|quick ?start|start|usage|use|using|deploy\w*|run|running|set ?up|examples?|tutorial|cli|commands?|self-host\w*|integrations?|how to|guide|configur\w*)\b/i],
  ['what_it_does', /\b(features|overview|highlights|capabilities|introduction|purpose|motivation|goals|what (?:is|are|it does|does|you can|can)|^why|^about|^description|^summary)\b/i],
];

const PEOPLE = '(?:developers?|engineers?|teams?|companies|organi[sz]ations?|businesses|users|researchers?|scientists?|students?|teachers?|analysts?|designers?|creators?|beginners|enterprises?|startups?|customers|clients|managers?|maintainers|admins?|administrators?|operators?)';
const SAYS_FOR_WHOM = new RegExp(`\\b(?:for|helps?|lets?|enables?|allows?|used by|aimed at|built for|designed for|made for|every)\\s(?:\\S+\\s){0,4}?${PEOPLE}\\b`, 'i');
const LOOKED_AT = 2_000;

export function isAboutTheProject(headings: readonly string[]): boolean {
  // The first heading is usually the document's title.
  return headings.some((heading) => ABOUT_THE_PROJECT.test(heading));
}

// The nearest heading that says something decides, so a step under "Quickstart" is about use.
export function questionOfHeadings(headings: readonly string[]): RepositoryQuestion | null {
  for (const heading of [...headings].reverse()) {
    const found = HEADING_WORDS.find(([, words]) => words.test(heading));
    if (found !== undefined) {
      return found[0];
    }
  }
  return null;
}

export function saysForWhom(block: Pick<MarkdownBlock, 'kind' | 'text'>): boolean {
  return block.kind !== 'code' && SAYS_FOR_WHOM.test(block.text.slice(0, LOOKED_AT));
}
