// The commands' own sentences, as the page shows them.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { notesForPage, sentencesForPage } from './page-sentences.ts';

const forPage = sentencesForPage(['scn_01', 'scn_02', 'a"b']);

test('a scene is called by its number, as on the page', () => {
  assert.equal(forPage('Scene "scn_02": its words are gone.'), 'Scene 2: its words are gone.');
  assert.equal(forPage('Warning: scene "a\\"b" was sent before.'), 'Warning: scene 3 was sent before.');
  assert.equal(forPage('Scene "scn_01", "scn_02" may have cost up to $1 more.'), 'Scenes 1 and 2 may have cost up to $1 more.');
  assert.equal(forPage('  "scn_02"  41 characters'), '  Scene 2: 41 characters');
  assert.equal(forPage('Not compared: 2 of 3 scenes (scn_01, scn_02).'), 'Not compared: 2 of 3 scenes (scenes 1 and 2).');
});

test('what is not the id of a scene stays as it is', () => {
  for (const line of ['Scene "scn_09": gone.', 'voice "scn_01", model x', '1 element (elm_1)', '2 scenes (scn_01, other)', 'Scene "scn_01", "scn_09" x']) {
    assert.equal(forPage(line), line);
  }
});

test('brackets are a list of scenes only where the check lists scenes', () => {
  const withShortIds = sentencesForPage(['s', '70%', 'free']);
  for (const line of ['4 request(s), 41 characters', '7 of 10 (70%; 70% needed)', 'Silence (free)', '1 element (s)']) {
    assert.equal(withShortIds(line), line);
  }
  assert.equal(withShortIds('Not compared: 1 of 3 scenes (s).'), 'Not compared: 1 of 3 scenes (scene 1).');
  assert.equal(withShortIds('2 scenes that cite evidence (s, free).'), '2 scenes that cite evidence (scenes 1 and 3).');
});

test('advice for the command line becomes advice for the page', () => {
  assert.equal(forPage('It speaks the earlier words; run voice again.'), 'It speaks the earlier words; record it again or use “Remake voice” under “Narration”.');
  assert.equal(forPage('Your recording speaks the earlier words; record it again (for a file that you put in voice/ yourself, then run voice --driver files), or use its take again in the script editor if it still fits.'), 'Your recording speaks the earlier words; record it again, or use its take again under “Narration” if it still fits.');
  assert.equal(forPage('Op 2: "x" is unknown.'), '"x" is unknown.');
});

test('after a save the page speaks of the video file only, and of no command', () => {
  const made = (file: string) => `${file} was made from revision 0 of the plan; run render again.`;
  const notes = notesForPage(['Another note.', made('video.mp4'), made('manifest.json'), made('captions.srt')]);
  assert.deepEqual(notes, ['Another note.', 'The video file is older than these words. To get a new one, prepare it again under “Download”.']);
});
