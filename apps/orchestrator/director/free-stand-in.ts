// A stand-in for the model that costs nothing, so the whole plan step can be tried
// without a key. Its replies are deterministic and built only from the prompt it is
// given: it never invents an id, so the plan it produces is valid but plainly not
// written by a model (the plan's outline says so).
import { normalizeCaptionText } from '../../../packages/render/src/captions.ts';
import { loadCaptionFontMetrics, uncoveredCharacters } from '../../../packages/render/src/font-metrics.ts';
import type { FontMetrics } from '../../../packages/render/src/font-metrics.ts';
import { ZERO_USAGE } from '../gateway/model-gateway.ts';
import type { JsonRequest, ModelGateway, ModelReply, TextRequest } from '../gateway/model-gateway.ts';
import { NARRATION_PROMPT_TEMPLATE } from './narrate.ts';
import type { NarrationReply } from './narrate.ts';
import type { OutlineReply } from './outline.ts';
import { pythonSplitWhitespace } from './python-text.ts';

export const FREE_STAND_IN_NOTE = 'Written by the free stand-in, not by a model.';

const TEXT_REPLY = 'Summary not written: free stand-in.';
const OUTLINE_TEXT = 'Free stand-in plan, not written by a model: one scene per slide.';
// Said, with its citation, in place of evidence that has no drawable character.
const UNDRAWABLE_TEXT = 'text that captions cannot show';
// At most this many sentences per scene, one per evidence span.
const MAX_SENTENCES = 3;
// A text with fewer words, and without a full stop, counts as a label.
const MIN_SENTENCE_WORDS = 6;

// A real unit tag as the outline prompt writes it. Deck text cannot fake one: its '<'
// before a prompt tag name has become '&lt;' (neutralizePromptTags), and ids are limited
// to [A-Za-z0-9_.:-] (assertPromptSafeDeck).
const UNIT_TAG = /<unit id="([A-Za-z0-9_.:-]+)"/g;

// The narration prompt's evidence block: '<evidence>' on its own line, the span lines,
// '</evidence>' on its own line. Deck text cannot fake these tags either, so the first
// match is the real block.
const EVIDENCE_BLOCK = /\n<evidence>\n([\s\S]*?)\n<\/evidence>\n/;
// One evidence line: `- [id] "text"`. The text is one line (evidenceLineText).
const EVIDENCE_LINE = /^- \[([A-Za-z0-9_.:-]+)\] "(.*)"$/;
// The words around the word budget on its line of the narration prompt. Read from the template,
// so the stand-in still finds the budget after the prompt's words change.
const WORD_BUDGET_FIELD = '{word_budget}';
const WORD_BUDGET_LINE = NARRATION_PROMPT_TEMPLATE.split('\n').find((line) => line.includes(WORD_BUDGET_FIELD)) ?? '';
const [BEFORE_WORD_BUDGET = '', AFTER_WORD_BUDGET = ''] = WORD_BUDGET_LINE.split(WORD_BUDGET_FIELD);

interface EvidenceLine {
  id: string;
  text: string;
}

function unitIdsInPrompt(prompt: string): string[] {
  return [...prompt.matchAll(UNIT_TAG)].map((match) => match[1] as string);
}

// One scene per unit, in prompt order. No featured ids: normalisation then features every
// eligible element of the unit.
function outlineReply(prompt: string): OutlineReply {
  const scenes = unitIdsInPrompt(prompt).map((unitId) => ({ unit_ids: [unitId], featured_element_ids: [], summary: '' }));
  return { outline: OUTLINE_TEXT, scenes, dropped_unit_ids: [] };
}

function evidenceLinesInPrompt(prompt: string): EvidenceLine[] {
  const block = EVIDENCE_BLOCK.exec(prompt)?.[1] ?? '';
  const lines: EvidenceLine[] = [];
  for (const line of block.split('\n')) {
    const match = EVIDENCE_LINE.exec(line);
    if (match !== null) {
      lines.push({ id: match[1] as string, text: match[2] as string });
    }
  }
  return lines;
}

function wordBudgetInPrompt(prompt: string): number {
  const budgetLine = prompt
    .split('\n')
    .find((line) => line.startsWith(BEFORE_WORD_BUDGET) && line.endsWith(AFTER_WORD_BUDGET));
  if (budgetLine === undefined) {
    return 0;
  }
  const budgetText = budgetLine.slice(BEFORE_WORD_BUDGET.length, budgetLine.length - AFTER_WORD_BUDGET.length);
  return Number(budgetText);
}

// The text without the characters the caption font cannot draw, because `render` refuses a
// narration that holds one. The render package decides which those are. A text it can draw is
// returned exactly as it is; in any other, the spaces left behind become single ones. A word
// that would then show another number ('3\u22154' without its division slash is '34') is left
// out whole.
function drawableText(text: string, metrics: FontMetrics): string {
  // Captions turn every white space into a plain space, so a tab is not a missing character.
  const captionText = normalizeCaptionText(text);
  const missing = new Set(uncoveredCharacters(captionText, metrics));
  if (missing.size === 0) {
    return text;
  }
  const words = captionText.split(' ').filter((word) => !wouldJoinDigits(word, missing));
  const kept = [...words.join(' ')].filter((character) => !missing.has(character)).join('');
  const tidied = normalizeCaptionText(kept);
  return tidied === '' ? UNDRAWABLE_TEXT : tidied;
}

const DIGIT = /\p{N}/u;

// True when two digits of the word are kept and only missing characters stand between them.
function wouldJoinDigits(word: string, missing: ReadonlySet<string>): boolean {
  let lastKeptIsDigit = false;
  let hasSkipped = false;
  for (const character of word) {
    if (missing.has(character)) {
      hasSkipped = true;
      continue;
    }
    const isDigit = DIGIT.test(character);
    if (isDigit && lastKeptIsDigit && hasSkipped) {
      return true;
    }
    lastKeptIsDigit = isDigit;
    hasSkipped = false;
  }
  return false;
}

// A text of several words is said as it stands, so a slide made from an approved story says what was
// approved. A label such as "Region" is no sentence, and said alone its scene would be over at once.
function sentenceFor(text: string): string {
  if (/[.!?…]\s*$/u.test(text)) {
    return text;
  }
  const isLabel = pythonSplitWhitespace(text).length < MIN_SENTENCE_WORDS;
  return isLabel ? `The slide shows ${text}.` : `${text}.`;
}

// One sentence per evidence span, citing it, for the first three spans. It stops before a
// sentence that would go over the word budget, but always keeps the first, so a scene with
// evidence never ends up silent (assembly trims a long narration to the budget anyway). A scene
// without evidence is silent: any sentence would be a claim that the fact check cannot support.
function narrationReply(prompt: string, metrics: FontMetrics): NarrationReply {
  const evidence = evidenceLinesInPrompt(prompt);
  const wordBudget = wordBudgetInPrompt(prompt);
  const sentences: NarrationReply['sentences'] = [];
  let wordCount = 0;
  for (const span of evidence.slice(0, MAX_SENTENCES)) {
    const text = sentenceFor(drawableText(span.text, metrics));
    const sentenceWords = pythonSplitWhitespace(text).length;
    const isFirst = sentences.length === 0;
    if (!isFirst && wordCount + sentenceWords > wordBudget) {
      break;
    }
    sentences.push({ text, evidence_refs: [span.id] });
    wordCount += sentenceWords;
  }
  return { sentences };
}

export function createFreeStandInGateway(): ModelGateway {
  // Read once, at the first narration. Scenes are narrated several at a time: if each read the
  // file for itself, the replies would come back in a different order from run to run, and so
  // would the calls in plan-cost.json.
  let fontMetrics: Promise<FontMetrics> | null = null;

  return {
    name: 'free-stand-in',

    async sendText(_request: TextRequest): Promise<ModelReply<string>> {
      return { value: TEXT_REPLY, usage: ZERO_USAGE, fromCache: false };
    },

    async sendJson<T>(request: JsonRequest<T>): Promise<ModelReply<T>> {
      let reply;
      if (request.stage === 'outline') {
        reply = outlineReply(request.prompt);
      } else {
        fontMetrics ??= loadCaptionFontMetrics();
        reply = narrationReply(request.prompt, await fontMetrics);
      }
      // Parsed with the request's own schema, which also gives the reply the caller's type.
      return { value: request.schema.parse(reply), usage: ZERO_USAGE, fromCache: false };
    },
  };
}
