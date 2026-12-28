import assert from 'node:assert/strict';
import { test } from 'node:test';
import { MAX_TITLE_LENGTH } from '../server/new-video-types.ts';
import { stepLines, suggestTitle, titlesLine } from './new-video-words.ts';
import { fileProblem } from './source-kinds.ts';

const words = { title: 'T', sourceName: 'a.pptx', steps: ['source', 'scenes', 'words'] as const, noPictures: 'No pictures.', doing: null };

test('the name of the video comes from the brief, or else from the file', () => {
  assert.equal(suggestTitle('week.brief.json', '{"title":" The week "}'), 'The week');
  for (const text of [null, '', '{', 'null', '[]', '{"title":7}', '{"title":" "}']) {
    assert.equal(suggestTitle('week.brief.json', text), 'week.brief', String(text));
  }
  assert.equal(suggestTitle(`${'x'.repeat(200)}.pptx`, null).length, MAX_TITLE_LENGTH);
});

test('each step is done, going on or waiting as it really is', () => {
  const lines = stepLines({ ...words, state: 'running', step: 'scenes' });
  assert.deepEqual(lines.map(({ state }) => state), ['done', 'now', 'waiting']);
  assert.deepEqual(lines[0], { state: 'done', text: 'Source ready', details: ['a.pptx', 'No pictures.'] });
});

test('a failure stands at its step, and nothing after it is said to be done', () => {
  const lines = stepLines({ ...words, state: 'failed', step: 'source', messages: ['Because.'] });
  assert.deepEqual(lines.map(({ state }) => state), ['failed', 'waiting', 'waiting']);
  assert.deepEqual(lines[0]?.details, ['a.pptx', 'No pictures.', 'Because.']);
});

test('only the steps that this video needs are named', () => {
  const lines = stepLines({ ...words, steps: ['slides', 'scenes', 'words'], state: 'running', step: 'slides' });
  assert.deepEqual(lines.map(({ text }) => text), ['Making slides from your story…', 'Scenes', 'Narration and captions']);
  const reading = stepLines({ ...words, steps: ['source'], doing: 'Reading the PDF', state: 'running', step: 'source' });
  assert.deepEqual(reading.map(({ text }) => text), ['Reading the PDF…']);
});

test('a finished video names its scenes, but not a hundred of them', () => {
  const lines = stepLines({ ...words, state: 'ready', projectId: 'x', made: 'video', sceneTitles: ['One', 'Two'] });
  assert.deepEqual([lines[1]?.text, lines[1]?.details], ['2 scenes arranged', ['One → Two']]);
  assert.equal(titlesLine(Array.from({ length: 10 }, (_, index) => String(index))), '0 → 1 → 2 → 3 → 4 → 5 → 6 → 7 → and 2 more');
});

test('another kind of file and one that is too large are refused in one sentence', () => {
  assert.equal(fileProblem('Deck.PPTX', 10), null);
  assert.equal(fileProblem('Notes.markdown', 10), null);
  assert.equal(
    fileProblem('a.xlsx', 10),
    '“a.xlsx” cannot be used. These can: PowerPoint (.pptx), PDF (.pdf), Word (.docx) and Jupyter notebook (.ipynb), up to 50 MB; Markdown (.md), plain text (.txt) and saved web page (.html), up to 10 MB; Briefrender brief (.json), up to 1 MB.',
  );
  assert.equal(fileProblem('a.json', 1_000_001), 'This file is too large: a file of this kind may have up to 1 MB.');
});
