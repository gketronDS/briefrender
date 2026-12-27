import assert from 'node:assert/strict';
import { test } from 'node:test';
import { breakLines, codeLines, findFace, isSupportedFamily, undrawableCharacters } from './text-fit.ts';

const regular = findFace('Liberation Sans', 'regular');

test('a family is measured, or not supported; Arial and Calibri use the fonts made to their widths', () => {
  assert.ok(isSupportedFamily('Inter'));
  assert.ok(!isSupportedFamily('Comic Sans MS'));
  assert.ok(!isSupportedFamily('toString'));
  assert.equal(findFace('Arial', 'bold'), findFace('Liberation Sans', 'bold'));
  assert.equal(findFace('Calibri', 'regular'), findFace('Carlito', 'regular'));
});

test('text is broken into lines at spaces, by measured width', () => {
  // In Liberation Sans "a" is 1139 and a space 569 of 2048 units: at 20.48 pt, 11.39 pt and 5.69 pt.
  const fits = { sizePt: 20.48, face: regular };
  assert.deepEqual(breakLines('aa aa', { ...fits, widthPt: 55 }), ['aa aa']); // 51.25 pt plus the 3 % reserve
  assert.deepEqual(breakLines('aa aa', { ...fits, widthPt: 50 }), ['aa', 'aa']);
  assert.deepEqual(breakLines('aa aa aa aa', { ...fits, widthPt: 55 }), ['aa aa', 'aa aa']);
  assert.deepEqual(breakLines(' a\n\naa', { ...fits, widthPt: 55 }), [' a', '', 'aa'], 'spaces and empty lines are kept');
});

test('a word wider than the box cannot be broken into lines', () => {
  assert.equal(breakLines('a aaaaaaaaaa', { sizePt: 20.48, face: regular, widthPt: 60 }), null);
});

test('code keeps its lines and its spaces; a line that is too wide is not broken', () => {
  const box = { sizePt: 10, face: findFace('Liberation Mono', 'regular'), widthPt: 100 }; // 6.18 pt a character
  assert.deepEqual(codeLines('if a:\n    b  c\n', box), ['if a:', '    b  c', '']);
  assert.equal(codeLines('a b c d e f g h i', box), null);
});

test('a space where a line may not break holds the words together', () => {
  const box = { sizePt: 20.48, face: regular, widthPt: 55 };
  // Unicode's rules never start a line with "!" or "/", even after a space.
  assert.equal(breakLines('aaaa !!', box), null);
  assert.equal(breakLines('aaa\u00a0aa', box), null);
});

test('lines are at least 1.2 em apart, and further when the font declares more', () => {
  assert.equal(regular.lineHeightEm, 1.2); // the font itself declares 1.15
  assert.ok(findFace('Carlito', 'bold').lineHeightEm > 1.2);
});

test('characters the font lacks, and marks that stack on others, are named once', () => {
  assert.deepEqual(undrawableCharacters('Zoë → naïve €5', regular), []);
  assert.deepEqual(undrawableCharacters('a😀中😀e\u0301\u200b', regular), ['😀', '中', '\u0301', '\u200b']);
});
