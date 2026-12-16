import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readFixtureDeck } from '../testing/fixture-decks.ts';
import { rezipWith } from '../testing/stored-zip.ts';
import { readPresentation } from './presentation.ts';
import { relationshipsPartName } from './relationships.ts';
import { openPptxPackage } from './zip.ts';
import type { PptxPackage } from './zip.ts';

function partText(pkg: PptxPackage, partName: string): string {
  const bytes = pkg.parts.get(partName);
  assert.ok(bytes !== undefined, `${partName} missing`);
  return new TextDecoder().decode(bytes);
}

test('lists slides in sldIdLst order, not file-name order', async () => {
  const pkg = await openPptxPackage(await readFixtureDeck('groups-and-pictures'));
  const presentation = readPresentation(pkg);
  assert.equal(presentation.partName, 'ppt/presentation.xml');
  assert.deepEqual(presentation.slidePartNames, ['ppt/slides/slide2.xml', 'ppt/slides/slide1.xml']);
});

test('reads the slide size in EMU, and null when sldSz is absent', async () => {
  const quirks = readPresentation(await openPptxPackage(await readFixtureDeck('real-world-quirks')));
  assert.equal(quirks.slideWidthEmu, 9144000);
  assert.equal(quirks.slideHeightEmu, 5143500);

  const withoutSlideSize = await rezipWith(await readFixtureDeck('basic-shapes'), (name, data) => {
    if (name !== 'ppt/presentation.xml') {
      return data;
    }
    const xml = new TextDecoder().decode(data);
    const edited = xml.replace(/<p:sldSz[^>]*\/>/, '');
    assert.notEqual(edited, xml, 'basic-shapes presentation.xml should contain <p:sldSz .../>');
    return edited;
  });
  const basic = readPresentation(await openPptxPackage(withoutSlideSize));
  assert.equal(basic.slideWidthEmu, null);
  assert.equal(basic.slideHeightEmu, null);
});

test('the fixtures contain the zip-level features parity relies on', async () => {
  const basicPkg = await openPptxPackage(await readFixtureDeck('basic-shapes'));
  assert.match(partText(basicPkg, 'ppt/slides/slide3.xml'), /show="0"/);
  assert.equal(readPresentation(basicPkg).slidePartNames.length, 3);

  const groupsPkg = await openPptxPackage(await readFixtureDeck('groups-and-pictures'));
  const groupsSlides = readPresentation(groupsPkg).slidePartNames;
  assert.ok(groupsSlides.some((slidePart) => partText(groupsPkg, slidePart).includes('<p:grpSp>')));

  const quirksPkg = await openPptxPackage(await readFixtureDeck('real-world-quirks'));
  const firstQuirksSlide = readPresentation(quirksPkg).slidePartNames[0];
  assert.ok(firstQuirksSlide !== undefined);
  assert.match(partText(quirksPkg, firstQuirksSlide), /mc:AlternateContent/);
  assert.match(partText(quirksPkg, relationshipsPartName(firstQuirksSlide)), /Target="\/ppt\//);
});

test('a slide relationship whose part is missing is a missing_part error', async () => {
  const withoutSlide2 = await rezipWith(await readFixtureDeck('basic-shapes'), (name, data) =>
    name === 'ppt/slides/slide2.xml' ? null : data,
  );
  const pkg = await openPptxPackage(withoutSlide2);
  assert.throws(() => readPresentation(pkg), {
    code: 'missing_part',
    message: /ppt\/slides\/slide2\.xml/,
  });
});
