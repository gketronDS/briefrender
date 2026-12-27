import assert from 'node:assert/strict';
import { test } from 'node:test';
import { countLines, findFace, isSupportedFamily, undrawableCharacters } from './text-fit.ts';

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
  assert.equal(countLines('aa aa', { ...fits, widthPt: 55 }), 1); // 51.25 pt plus the 3 % reserve
  assert.equal(countLines('aa aa', { ...fits, widthPt: 50 }), 2);
  assert.equal(countLines('aa aa aa aa', { ...fits, widthPt: 55 }), 2);
});

test('a word wider than the box cannot be broken into lines', () => {
  assert.equal(countLines('a aaaaaaaaaa', { sizePt: 20.48, face: regular, widthPt: 60 }), null);
});

test('a space where a line may not break holds the words together', () => {
  const box = { sizePt: 20.48, face: regular, widthPt: 55 };
  // LibreOffice never starts a line with "!" or "/", even after a space.
  assert.equal(countLines('aaaa !!', box), null);
  assert.equal(countLines('aaa\u00a0aa', box), null);
});

test('a line is never taken as lower than the 1.2 em that LibreOffice gives every font', () => {
  assert.equal(regular.lineHeightEm, 1.2); // the font itself declares 1.15
  assert.ok(findFace('Carlito', 'bold').lineHeightEm > 1.2);
});

test('characters the font lacks, and marks that stack on others, are named once', () => {
  assert.deepEqual(undrawableCharacters('Zoë → naïve €5', regular), []);
  assert.deepEqual(undrawableCharacters('a😀中😀e\u0301\u200b', regular), ['😀', '中', '\u0301', '\u200b']);
});
