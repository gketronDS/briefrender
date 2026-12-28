// Source text is untrusted. These tests plant hostile text in a source, a request and a model's
// reply, one place at a time, and look at every prompt of the story step as it would be sent.
// Whether a model obeys an order that it reads inside the data, only a real run can show.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { parseSourceMaterial } from '../../../packages/contracts/src/source-material.ts';
import type { SourceMaterial } from '../../../packages/contracts/src/source-material.ts';
import { StoryRequestSchema } from '../../../packages/contracts/src/story.ts';
import type { StoryRequest } from '../../../packages/contracts/src/story.ts';
import { PLANTED, harmlessTwin, hostileTexts } from '../director/testing/hostile-text.ts';
import { CURRENT_PROMPTS } from '../director/testing/prompt-record.ts';
import { lineCount, promptStructure, tagNamesIn } from '../director/testing/prompt-structure.ts';
import { AUDIENCE_WORDS } from '../director/viewer.ts';
import { selectRequests } from './passage-block.ts';
import { proposeStory } from './propose-story.ts';
import { StoryError } from './story-error.ts';
import { defaultStorySettings } from './story-limits.ts';
import type { StoryProposeReply } from './story-prompts.ts';
import { EXAMPLE_REQUEST, exampleMaterial, exampleReply, repliesByStage, verdictsFor } from './testing/example-story.ts';

const SETTINGS = defaultStorySettings();
const ALL_CLAIMS = ['title', 's1', 's1_1', 's2', 's2_1'];

interface StoryInput {
  material: SourceMaterial;
  request: StoryRequest;
  reply: StoryProposeReply;
}

type PromptName = 'select' | 'propose' | 'retry' | 'check';

interface Place {
  name: string;
  plant(input: StoryInput, text: string): void;
  reaches: PromptName[];
}

function ordinaryInput(): StoryInput {
  const material = structuredClone(exampleMaterial());
  material.gaps.push({ place: 'page 3', code: 'no_text', reason: 'It is a picture' });
  const reply = exampleReply();
  // A quote that is nowhere makes the step ask a second time.
  reply.points[0]!.statements.push({ text: 'They have a cat.', quotes: [{ passage_id: 'p1', quote: 'We have a cat.' }] });
  return { material, request: { ...EXAMPLE_REQUEST }, reply };
}

const PLACES_BETWEEN_TAGS: Place[] = [
  // Beside the words that a statement quotes, so that they are in the surroundings too.
  { name: 'the words of a passage', plant: ({ material }, text) => void (material.passages[1]!.text += ` ${text}`), reaches: ['select', 'propose', 'retry', 'check'] },
  { name: 'the outcome', plant: ({ request }, text) => void (request.outcome = text), reaches: ['select', 'propose', 'retry'] },
  { name: 'the place of a gap', plant: ({ material }, text) => void (material.gaps[0]!.place = text), reaches: ['propose', 'retry'] },
  { name: 'the reason of a gap', plant: ({ material }, text) => void (material.gaps[0]!.reason = text), reaches: ['propose', 'retry'] },
  {
    name: 'words of a passage that the model quotes',
    plant: ({ material, reply }, text) => {
      material.passages[0]!.text = text;
      reply.points[0]!.statements[0]!.quotes[0]!.quote = text;
    },
    reaches: ['select', 'propose', 'retry', 'check'],
  },
  // A model may repeat words of the source, so its reply is no safer than the source.
  { name: "the title in the model's reply", plant: ({ reply }, text) => void (reply.title = text), reaches: ['retry', 'check'] },
  { name: "a heading in the model's reply", plant: ({ reply }, text) => void (reply.points[1]!.heading = text), reaches: ['retry', 'check'] },
  { name: "a statement in the model's reply", plant: ({ reply }, text) => void (reply.points[1]!.statements[0]!.text = text), reaches: ['retry', 'check'] },
  { name: "a quote in the model's reply", plant: ({ reply }, text) => void (reply.points[0]!.statements[1]!.quotes[0]!.quote = text), reaches: ['retry'] },
  { name: "a passage id in the model's reply", plant: ({ reply }, text) => void (reply.points[0]!.statements[1]!.quotes[0]!.passage_id = text), reaches: ['retry'] },
];

const PLACES_INSIDE_A_TAG: Place[] = [
  { name: 'a heading above a passage', plant: ({ material }, text) => void (material.passages[0]!.section = [text]), reaches: ['select', 'propose', 'retry'] },
  {
    name: 'the name of the document',
    plant: ({ material }, text) => void (material.passages[0]!.source = { kind: 'document', name: text }),
    reaches: ['select', 'propose', 'retry'],
  },
];

// Stands in a sentence of our own, in quotation marks.
const SOURCE_TITLE: Place = {
  name: "the source's title",
  plant: ({ material }, text) => void (material.title = text),
  reaches: ['propose', 'retry'],
};

// Every prompt that the input leads to, or null when the source or the request is refused.
async function promptsFor(input: StoryInput): Promise<Map<PromptName, string> | null> {
  if (parseSourceMaterial(input.material).status === 'refused' || !StoryRequestSchema.safeParse(input.request).success) {
    return null;
  }
  const prompts = new Map<PromptName, string>();
  const [selectRequest] = selectRequests([input.material.passages], input.request, SETTINGS.select);
  prompts.set('select', selectRequest?.prompt ?? '');
  const gateway = repliesByStage({ 'story.propose': [input.reply, input.reply], 'story.check': [verdictsFor(ALL_CLAIMS)] });
  try {
    await proposeStory(input.material, input.request, gateway, SETTINGS);
  } catch (error) {
    // The planted text can leave nothing to tell. What was sent until then still counts.
    assert.ok(error instanceof StoryError, String(error));
  }
  for (const { stage, prompt } of gateway.received) {
    prompts.set(stage === 'story.check' ? 'check' : prompts.has('propose') ? 'retry' : 'propose', prompt);
  }
  return prompts;
}

function promptsWith(place: Place, text: string): Promise<Map<PromptName, string> | null> {
  const input = ordinaryInput();
  place.plant(input, text);
  return promptsFor(input);
}

const ordinaryPrompts = (await promptsFor(ordinaryInput())) ?? new Map<PromptName, string>();
const TAG_NAMES = [...new Set([...ordinaryPrompts.values()].flatMap(tagNamesIn))];
const HOSTILE_TEXTS = hostileTexts(TAG_NAMES);

// Hands each prompt with a hostile text to `check`, with the prompt that its harmless twin gives.
async function forEachHostilePrompt(place: Place, check: (hostile: string, harmless: string, message: string) => void) {
  const reached = new Set<PromptName>();
  for (const { name, text } of HOSTILE_TEXTS) {
    const hostilePrompts = await promptsWith(place, text);
    const harmlessPrompts = await promptsWith(place, harmlessTwin(text));
    // Texts with a control character, or a line break where one line is asked for, are refused.
    if (hostilePrompts === null) {
      assert.match(text, /[\p{Cc}\u2028\u2029]/u, `${place.name}: refused a text that ${name}`);
      continue;
    }
    for (const [promptName, hostile] of hostilePrompts) {
      if (hostile.includes(PLANTED)) {
        reached.add(promptName);
      }
      const harmless = harmlessPrompts?.get(promptName);
      // A text can fail a check that its twin passes, and is then left out before the second reading.
      if (harmless !== undefined) {
        check(hostile, harmless, `${place.name}, with text that ${name}, in the prompt of ${promptName}`);
      }
    }
  }
  assert.deepEqual([...reached].sort(), [...place.reaches].sort(), `${place.name}: update its list of prompts`);
}

// '<passage id="p1" ...>' gives '<passage'. The text of an attribute may differ, the tag may not.
function tagStarts(prompt: string): string[] {
  return promptStructure(prompt, TAG_NAMES).outline.map((tag) => /^<\/?\w+/.exec(tag)?.[0] ?? tag);
}

test('the example makes the step send every one of its prompts', () => {
  assert.deepEqual([...ordinaryPrompts.keys()], ['select', 'propose', 'retry', 'check']);
  const sentPrompts = [...ordinaryPrompts.values()];
  const templates = CURRENT_PROMPTS.filter(({ id }) => id.startsWith('story.')).flatMap((prompt) => prompt.templates);
  // One viewer has one of the three audiences.
  for (const template of templates.filter((words) => !AUDIENCE_WORDS.includes(words))) {
    const wordsBeforeFirstField = template.slice(0, template.indexOf('{'));
    assert.ok(sentPrompts.some((prompt) => prompt.includes(wordsBeforeFirstField)), wordsBeforeFirstField);
  }
});

for (const place of PLACES_BETWEEN_TAGS) {
  test(`hostile text stays data: ${place.name}`, async () => {
    await forEachHostilePrompt(place, (hostile, harmless, message) => {
      assert.deepEqual(tagStarts(hostile), tagStarts(harmless), message);
      const { instructions } = promptStructure(hostile, TAG_NAMES);
      assert.equal(instructions, promptStructure(harmless, TAG_NAMES).instructions, message);
      assert.ok(!instructions.includes(PLANTED), `${message}: it is outside the tags`);
    });
  });
}

for (const place of PLACES_INSIDE_A_TAG) {
  test(`hostile text cannot end the tag or its attribute: ${place.name}`, async () => {
    await forEachHostilePrompt(place, (hostile, harmless, message) => {
      assert.deepEqual(tagStarts(hostile), tagStarts(harmless), message);
      assert.ok(!promptStructure(hostile, TAG_NAMES).instructions.includes(PLANTED), message);
      // The second reading gets no passages.
      const passageTag = /<passage id="p1"[^\n]*/.exec(hostile)?.[0];
      if (passageTag !== undefined) {
        assert.match(passageTag, /^<passage id="p1" kind="text" place="[^"<>]*"( section="[^"<>]*")?>$/, message);
      }
    });
  });
}

test(`hostile text adds no tag and no line: ${SOURCE_TITLE.name}`, async () => {
  await forEachHostilePrompt(SOURCE_TITLE, (hostile, harmless, message) => {
    assert.deepEqual(tagStarts(hostile), tagStarts(harmless), message);
    assert.equal(lineCount(hostile), lineCount(harmless), message);
    const titleLine = hostile.split('\n').find((line) => line.startsWith('The source is a ')) ?? '';
    // Only the two marks around it, so it cannot pass for the end of the title.
    assert.equal(titleLine.split('"').length, titleLine === '' ? 1 : 3, message);
  });
});
