import assert from 'node:assert/strict';
import { readdir } from 'node:fs/promises';
import { test } from 'node:test';
import { PROMPT_TAG_NAMES } from '../prompt-safety.ts';
import { RELEASED_PROMPTS } from '../released-prompts.ts';
import type { ReleasedPrompt } from '../released-prompts.ts';
import { ORIGINAL_PROMPTS } from './original-prompts.ts';
import { CURRENT_PROMPTS, promptRecordProblems, promptSha256 } from './prompt-record.ts';
import type { PromptWords } from './prompt-record.ts';

const PROMPT_FOLDERS = [new URL('../', import.meta.url), new URL('../../story/', import.meta.url)];

function released(prompt: PromptWords): ReleasedPrompt {
  return { id: prompt.id, version: prompt.version, sha256: promptSha256(prompt) };
}

// The one problem the check finds for a prompt, or a failed test.
function onlyProblem(prompt: PromptWords, record: ReleasedPrompt[]): string {
  const problems = promptRecordProblems([prompt], record);
  assert.equal(problems.length, 1, problems.join('\n'));
  return problems[0] as string;
}

const FIRST: PromptWords = { id: 'plan.greeting', version: '1', templates: ['Say hello.', 'Again.'] };
const SECOND: PromptWords = { ...FIRST, version: '2', templates: ['Say good day.', 'Again.'] };

test("today's prompts are in the record with today's words", () => {
  const problems = promptRecordProblems(CURRENT_PROMPTS, RELEASED_PROMPTS);
  assert.ok(problems.length === 0, problems.join('\n'));
});

test('the record still has the first version of every prompt, with its original words', () => {
  for (const original of ORIGINAL_PROMPTS) {
    const entry = RELEASED_PROMPTS.find((candidate) => candidate.id === original.id);
    assert.deepEqual(entry, released(original), `Put the first line of prompt ${original.id} back in released-prompts.ts.`);
  }
});

test('every template in the folders with prompts belongs to a prompt that is checked', async () => {
  const checkedTemplates = new Set(CURRENT_PROMPTS.flatMap((prompt) => prompt.templates));
  for (const folder of PROMPT_FOLDERS) {
    const fileNames = (await readdir(folder)).filter((name) => name.endsWith('.ts') && !name.endsWith('.test.ts'));
    let templateCount = 0;
    for (const fileName of fileNames) {
      const moduleExports = (await import(new URL(fileName, folder).href)) as Record<string, unknown>;
      for (const [exportName, value] of Object.entries(moduleExports)) {
        if (!exportName.endsWith('_TEMPLATE')) {
          continue;
        }
        templateCount += 1;
        assert.ok(
          checkedTemplates.has(value as string),
          `${exportName} in ${fileName} is not checked: add its prompt to CURRENT_PROMPTS in testing/prompt-record.ts.`,
        );
      }
    }
    assert.ok(templateCount >= 4, `the search found the templates in ${folder.pathname}`);
  }
});

test("deck text cannot fake a tag that a prompt's words use", () => {
  for (const prompt of CURRENT_PROMPTS) {
    const tags = prompt.templates.join('\n').matchAll(/<\/?([A-Za-z_]+)/g);
    for (const [, tagName] of tags) {
      assert.ok(
        PROMPT_TAG_NAMES.includes(tagName as string),
        `Prompt ${prompt.id} uses the tag <${tagName}>: add it to PROMPT_TAG_NAMES in prompt-safety.ts.`,
      );
    }
  }
});

test('changed words without a new version are named, with the line to add', () => {
  const changed = { ...FIRST, templates: SECOND.templates };
  assert.equal(
    onlyProblem(changed, [released(FIRST)]),
    'The words of prompt plan.greeting changed but its version is still 1: give it a new version next to its words, ' +
      'then add this line at the end of released-prompts.ts and keep the old ones: ' +
      `{ id: 'plan.greeting', version: '<new version>', sha256: '${promptSha256(changed)}' },`,
  );
});

test('a change of the retry suffix alone, or words moved into it, count as changed words', () => {
  const changedSuffix = { ...FIRST, templates: ['Say hello.', 'Once more.'] };
  const movedWords = { ...FIRST, templates: ['Say hello.Again.', ''] };
  for (const changed of [changedSuffix, movedWords]) {
    assert.match(onlyProblem(changed, [released(FIRST)]), /^The words of prompt plan\.greeting changed/);
  }
});

test('an old version reused with other words is refused', () => {
  const reused = { ...FIRST, templates: ['Say something new.', 'Again.'] };
  assert.equal(
    onlyProblem(reused, [released(FIRST), released(SECOND)]),
    "Version 1 of prompt plan.greeting was already released with other words: choose a version that is not in released-prompts.ts yet, or put that version's old words back.",
  );
});

test('a prompt or version that is not recorded is refused, with the line to add', () => {
  const lineToAdd = `{ id: 'plan.greeting', version: '2', sha256: '${promptSha256(SECOND)}' },`;
  for (const record of [[], [released(FIRST)]]) {
    const problem = onlyProblem(SECOND, record);
    assert.ok(problem.startsWith('Prompt plan.greeting version 2 is not in the record: add this line'), problem);
    assert.ok(problem.endsWith(lineToAdd), problem);
  }
});

test('a version recorded twice is refused', () => {
  const twice = [released(FIRST), { ...released(SECOND), version: '1' }];
  assert.match(onlyProblem(FIRST, twice), /^Prompt plan\.greeting version 1 is in released-prompts\.ts twice/);
});

test('going back to an earlier version needs no new line', () => {
  assert.deepEqual(promptRecordProblems([FIRST], [released(FIRST), released(SECOND)]), []);
});
