import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { readFixtureDeck, readReferenceDeck } from '../testing/fixture-decks.ts';
import type { FixtureDeckName } from '../testing/fixture-decks.ts';
import { chartPartContentHash, readChartDigest } from './chart.ts';
import { parseXmlBytes } from './xml.ts';
import { openPptxPackage } from './zip.ts';

const CHART_NAMESPACES =
  'xmlns:c="http://schemas.openxmlformats.org/drawingml/2006/chart" ' +
  'xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"';

// A whole chart part around the given c:plotArea content.
function chartXml(plotAreaInnerXml: string): string {
  return `<c:chartSpace ${CHART_NAMESPACES}><c:chart><c:plotArea>${plotAreaInnerXml}</c:plotArea></c:chart></c:chartSpace>`;
}

function digestOf(plotAreaInnerXml: string, shapeLabel = 'slide 1, shape 2') {
  const bytes = new TextEncoder().encode(chartXml(plotAreaInnerXml));
  return readChartDigest(parseXmlBytes(bytes, 'ppt/charts/chart1.xml'), shapeLabel);
}

function chartTypeOf(plotAreaInnerXml: string): string | null {
  return digestOf(plotAreaInnerXml).chart_type;
}

// A series with the given order and cached values (one c:pt per entry; null leaves a gap).
function series(order: number, values: (number | null)[] = [], extraXml = ''): string {
  const points = values
    .map((value, idx) => (value === null ? '' : `<c:pt idx="${idx}"><c:v>${value}</c:v></c:pt>`))
    .join('');
  return (
    `<c:ser><c:idx val="${order}"/><c:order val="${order}"/>${extraXml}` +
    `<c:val><c:numRef><c:numCache><c:ptCount val="${values.length}"/>${points}</c:numCache></c:numRef></c:val></c:ser>`
  );
}

const CHART_PART_NAME = /^ppt\/charts\/chart\d+\.xml$/;

// One recorded case from fixtures/charts/chart-cases.json (see its README).
interface ReferenceChartCase {
  name: string;
  chart_xml: string;
  reference: { digest: unknown } | { raises: string };
}

async function readReferenceChartCases(): Promise<ReferenceChartCase[]> {
  const casesUrl = new URL('../../fixtures/charts/chart-cases.json', import.meta.url);
  return JSON.parse(await readFile(casesUrl, 'utf8')) as ReferenceChartCase[];
}

test('every native chart in the fixtures matches its reference digest, found by content hash', async () => {
  const deckNames: FixtureDeckName[] = ['charts', 'real-world-quirks'];
  for (const deckName of deckNames) {
    const pkg = await openPptxPackage(await readFixtureDeck(deckName));
    const referenceDeck = await readReferenceDeck(deckName);
    const referenceCharts = Object.values(referenceDeck.elements).filter((element) => element.kind === 'chart');
    const chartParts = [...pkg.parts].filter(([partName]) => CHART_PART_NAME.test(partName));

    assert.ok(chartParts.length > 0, `${deckName} should contain chart parts`);
    assert.equal(chartParts.length, referenceCharts.length, `${deckName}: chart part count`);
    // Each part must match a different reference element, not the same one twice.
    const matchedReferenceIds = new Set<string>();
    for (const [partName, bytes] of chartParts) {
      const contentHash = chartPartContentHash(bytes);
      const referenceChart = referenceCharts.find((element) => element.content_hash === contentHash);
      assert.ok(referenceChart !== undefined, `${deckName}: no reference chart with the hash of ${partName}`);
      matchedReferenceIds.add(referenceChart.id);
      assert.deepEqual(readChartDigest(parseXmlBytes(bytes, partName), partName), referenceChart.native_chart);
    }
    assert.equal(matchedReferenceIds.size, chartParts.length, `${deckName}: every chart part matches its own reference element`);
  }
});

test("every reference chart case gives the reference's digest, or fails the deck where the reference raises", async () => {
  const cases = await readReferenceChartCases();
  assert.ok(cases.length >= 27, `expected at least 27 reference chart cases, found ${cases.length}`);
  for (const chartCase of cases) {
    const label = `chart case "${chartCase.name}"`;
    const read = () => readChartDigest(parseXmlBytes(new TextEncoder().encode(chartCase.chart_xml), 'case.xml'), label);
    if ('digest' in chartCase.reference) {
      // Through JSON, as the decomposer's output is: inf and nan become null.
      const digestAsJson: unknown = JSON.parse(JSON.stringify(read()));
      assert.deepEqual(digestAsJson, chartCase.reference.digest, label);
    } else {
      assert.throws(read, { code: 'unsupported_chart' }, `${label}: the reference raises ${chartCase.reference.raises}`);
    }
  }
});

test('maps every supported plot element to the python-pptx chart-type name', () => {
  const s = series(0, [1]);
  assert.equal(chartTypeOf(`<c:barChart><c:barDir val="col"/><c:grouping val="clustered"/>${s}</c:barChart>`), 'COLUMN_CLUSTERED');
  assert.equal(chartTypeOf(`<c:barChart><c:barDir val="bar"/><c:grouping val="stacked"/>${s}</c:barChart>`), 'BAR_STACKED');
  assert.equal(
    chartTypeOf(`<c:barChart><c:barDir val="col"/><c:grouping val="percentStacked"/>${s}</c:barChart>`),
    'COLUMN_STACKED_100',
  );
  assert.equal(chartTypeOf(`<c:lineChart>${s}</c:lineChart>`), 'LINE_MARKERS');
  const noMarkerSeries = series(0, [1], '<c:marker><c:symbol val="none"/></c:marker>');
  assert.equal(chartTypeOf(`<c:lineChart>${noMarkerSeries}</c:lineChart>`), 'LINE');
  assert.equal(chartTypeOf(`<c:pieChart>${series(0, [1], '<c:explosion val="10"/>')}</c:pieChart>`), 'PIE_EXPLODED');
  assert.equal(chartTypeOf(`<c:doughnutChart>${s}</c:doughnutChart>`), 'DOUGHNUT');
  assert.equal(chartTypeOf(`<c:areaChart>${s}</c:areaChart>`), 'AREA');
  assert.equal(chartTypeOf('<c:area3DChart><c:grouping val="stacked"/></c:area3DChart>'), 'THREE_D_AREA_STACKED');
  assert.equal(chartTypeOf(`<c:radarChart><c:radarStyle val="filled"/>${s}</c:radarChart>`), 'RADAR_FILLED');
  assert.equal(chartTypeOf(`<c:radarChart><c:radarStyle val="marker"/>${s}</c:radarChart>`), 'RADAR_MARKERS');
  const noLineSeries = series(0, [1], '<c:spPr><a:ln><a:noFill/></a:ln></c:spPr>');
  assert.equal(
    chartTypeOf(`<c:scatterChart><c:scatterStyle val="lineMarker"/>${noLineSeries}</c:scatterChart>`),
    'XY_SCATTER',
  );
  assert.equal(chartTypeOf(`<c:scatterChart><c:scatterStyle val="smoothMarker"/>${s}</c:scatterChart>`), 'XY_SCATTER_SMOOTH');
  assert.equal(chartTypeOf(`<c:bubbleChart>${s}</c:bubbleChart>`), 'BUBBLE');
  assert.equal(
    chartTypeOf(`<c:bubbleChart>${series(0, [1], '<c:bubble3D val="1"/>')}</c:bubbleChart>`),
    'BUBBLE_THREE_D_EFFECT',
  );
  assert.equal(chartTypeOf(`<c:barChart><c:barDir val="x"/>${s}</c:barChart>`), null);
});

test('orders series by c:order, takes names from cached points, and keeps missing points as null', () => {
  const cachedName = '<c:tx><c:strRef><c:f>Sheet1!$B$1</c:f><c:strCache><c:ptCount val="1"/><c:pt idx="0"><c:v>Second</c:v></c:pt></c:strCache></c:strRef></c:tx>';
  const literalName = '<c:tx><c:v>Lit</c:v></c:tx>';
  const digest = digestOf(
    `<c:barChart><c:barDir val="col"/>${series(1, [9], cachedName)}${series(0, [1, null, 3], literalName)}</c:barChart>`,
  );
  assert.deepEqual(digest.series, [
    { name: '', values: [1, null, 3] },
    { name: 'Second', values: [9] },
  ]);
});

test("takes categories from the first series' leaf level and pads to ptCount with empty strings", () => {
  const multiLevelCategories =
    '<c:cat><c:multiLvlStrRef><c:multiLvlStrCache><c:ptCount val="2"/>' +
    '<c:lvl><c:pt idx="0"><c:v>Leaf A</c:v></c:pt><c:pt idx="1"><c:v>Leaf B</c:v></c:pt></c:lvl>' +
    '<c:lvl><c:pt idx="0"><c:v>Parent</c:v></c:pt></c:lvl>' +
    '</c:multiLvlStrCache></c:multiLvlStrRef></c:cat>';
  const multiLevel = digestOf(`<c:barChart><c:barDir val="col"/>${series(0, [1, 2], multiLevelCategories)}</c:barChart>`);
  assert.deepEqual(multiLevel.categories, ['Leaf A', 'Leaf B']);

  const gappedCategories =
    '<c:cat><c:strRef><c:strCache><c:ptCount val="3"/>' +
    '<c:pt idx="0"><c:v>A</c:v></c:pt><c:pt idx="2"><c:v>C</c:v></c:pt>' +
    '</c:strCache></c:strRef></c:cat>';
  const gapped = digestOf(`<c:barChart><c:barDir val="col"/>${series(0, [1, 2, 3], gappedCategories)}</c:barChart>`);
  assert.deepEqual(gapped.categories, ['A', '', 'C']);
});

test('a chart without cached values has empty values and categories', () => {
  const uncachedSeries =
    '<c:ser><c:idx val="0"/><c:order val="0"/>' +
    '<c:cat><c:strRef><c:f>Sheet1!$A$2:$A$4</c:f></c:strRef></c:cat>' +
    '<c:val><c:numRef><c:f>Sheet1!$B$2:$B$4</c:f></c:numRef></c:val></c:ser>';
  const digest = digestOf(`<c:barChart><c:barDir val="col"/>${uncachedSeries}</c:barChart>`);
  assert.deepEqual(digest.series[0]?.values, []);
  assert.deepEqual(digest.categories, []);
});

test('finds axis titles the way python-pptx does', () => {
  const bar = `<c:barChart><c:barDir val="col"/>${series(0, [1])}</c:barChart>`;
  const richTitle = (text: string) =>
    `<c:title><c:tx><c:rich><a:bodyPr/><a:p><a:r><a:t>${text}</a:t></a:r></a:p></c:rich></c:tx></c:title>`;

  const dated = digestOf(`${bar}<c:dateAx>${richTitle('When')}</c:dateAx><c:valAx/>`);
  assert.equal(dated.axis_titles.category, 'When');

  const twoValueAxes = digestOf(`${bar}<c:catAx/><c:valAx>${richTitle('First')}</c:valAx><c:valAx>${richTitle('Second')}</c:valAx>`);
  assert.equal(twoValueAxes.axis_titles.value, 'Second');

  const cellReferenceTitle = '<c:title><c:tx><c:strRef><c:f>Sheet1!$A$1</c:f></c:strRef></c:tx></c:title>';
  const referenced = digestOf(`${bar}<c:catAx>${cellReferenceTitle}</c:catAx><c:valAx/>`);
  assert.deepEqual(referenced.axis_titles, { category: '', value: null });

  const pie = digestOf(`<c:pieChart>${series(0, [1])}</c:pieChart>`);
  assert.deepEqual(pie.axis_titles, { category: null, value: null });
});

test('unsupported plots, unknown grouping, a missing plot and non-numeric points throw unsupported_chart naming the shape', () => {
  const label = 'slide 4, shape 7';
  const unsupported = { code: 'unsupported_chart', message: /slide 4, shape 7/ };
  const cases = [
    `<c:bar3DChart><c:barDir val="col"/>${series(0, [1])}</c:bar3DChart>`,
    `<c:area3DChart><c:grouping val="stacked"/>${series(0, [1])}</c:area3DChart>`,
    `<c:barChart><c:barDir val="col"/><c:grouping val="standard"/>${series(0, [1])}</c:barChart>`,
    '',
    '<c:barChart><c:barDir val="col"/><c:ser><c:idx val="0"/><c:order val="0"/><c:val><c:numRef><c:numCache><c:ptCount val="1"/><c:pt idx="0"><c:v>abc</c:v></c:pt></c:numCache></c:numRef></c:val></c:ser></c:barChart>',
    `<c:radarChart>${series(0, [1])}</c:radarChart>`,
  ];
  for (const plotAreaInnerXml of cases) {
    assert.throws(() => digestOf(plotAreaInnerXml, label), unsupported, plotAreaInnerXml);
  }
});

test('refuses a chart that declares more data points than the limit, without building them', () => {
  const label = 'slide 9, shape 3';
  const tooLarge = { code: 'too_large', message: /slide 9, shape 3.*1,048,576/ };
  // A series that declares `declared` points but caches only the one at idx 0.
  const declaredSeries = (order: number, declared: number) =>
    `<c:ser><c:idx val="${order}"/><c:order val="${order}"/><c:val><c:numRef><c:numCache>` +
    `<c:ptCount val="${declared}"/><c:pt idx="0"><c:v>1</c:v></c:pt></c:numCache></c:numRef></c:val></c:ser>`;
  const bar = (inner: string) => `<c:barChart><c:barDir val="col"/>${inner}</c:barChart>`;

  // (b) runs first: the two declared counts are only too large together, so
  // without the guard this fails on the assertion instead of exhausting memory.
  assert.throws(() => digestOf(bar(declaredSeries(0, 600_000) + declaredSeries(1, 600_000)), label), tooLarge);
  // (a) One series declaring four billion points.
  assert.throws(() => digestOf(bar(declaredSeries(0, 4_000_000_000)), label), tooLarge);
  // (c) A category cache declaring four billion points.
  const hugeCategories = '<c:cat><c:strRef><c:strCache><c:ptCount val="4000000000"/></c:strCache></c:strRef></c:cat>';
  assert.throws(() => digestOf(bar(series(0, [1], hugeCategories)), label), tooLarge);
  // (d) Exactly the limit is accepted: the limit is "greater than", not "at least".
  const atLimit = digestOf(bar(declaredSeries(0, 1_048_576)), label);
  assert.equal(atLimit.series[0]?.values.length, 1_048_576);
});

test('hashes the chart part the way python-pptx re-serialises its XML declaration', () => {
  const body = chartXml(`<c:pieChart>${series(0, [1])}</c:pieChart>`);
  const pythonPptxDeclaration = "<?xml version='1.0' encoding='UTF-8' standalone='yes'?>\n";
  const expected = createHash('sha256').update(pythonPptxDeclaration + body, 'utf8').digest('hex');

  const variants = [
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\r\n${body}`,
    pythonPptxDeclaration + body,
    `\ufeff<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\r\n${body}`,
    body,
  ];
  for (const variant of variants) {
    assert.equal(chartPartContentHash(new TextEncoder().encode(variant)), expected, JSON.stringify(variant.slice(0, 60)));
  }
});
