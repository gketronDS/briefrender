// A checked brief and a brand -> the deck whose slides are drawn from its elements. Pure: it
// touches no files, and the same input always gives the same deck.
//
// The elements are the only place a slide's texts, chart data and boxes are stored. Everything
// else about a slide (sizes, colours, line breaks, bars) is worked out when it is drawn.
import { createHash } from 'node:crypto';
import type { Brief } from '../../../../packages/contracts/src/brief.ts';
import { CURRENT_SCHEMA_VERSION, parseDeck } from '../../../../packages/contracts/src/deck.ts';
import type { AssetRef, Deck, DeckBrand, VisualElement } from '../../../../packages/contracts/src/deck.ts';
import { drawUnit, frameRect } from '../../../../packages/render/src/slide/draw-unit.ts';
import { layOutSlide } from '../../../../packages/render/src/slide/layout.ts';
import type { PictureSizes } from '../../../../packages/render/src/slide/draw-unit.ts';
import type { PlacedElement } from '../../../../packages/render/src/slide/layout.ts';
import type { Brand } from './brand.ts';
import type { BriefPictures } from './brief-pictures.ts';
import type { DeckIssue } from './deck-issues.ts';

export interface MakeDeckInput {
  brief: Brief;
  // The brief file as it was read; the deck keeps its hash.
  briefBytes: Uint8Array;
  briefFileName: string;
  brand: Brand;
  // What loadBriefPictures read. A slide whose picture is not in it is refused.
  pictures?: BriefPictures;
}

// A picture to write beside deck.json, at a path relative to it.
export interface PictureFile {
  path: string;
  png: Uint8Array;
}

export type MadeDeck =
  // `pictureFiles`: the pictures on the slides, each once.
  | { status: 'made'; deck: Deck; logoFile: PictureFile | null; pictureFiles: PictureFile[] }
  | { status: 'refused'; issues: DeckIssue[] };

export function makeDeck(input: MakeDeckInput): MadeDeck {
  const { brief, brand, briefBytes } = input;
  const logoFile = brand.logo === null ? null : pictureFile(brand.logo.png);
  const deckBrand: DeckBrand = {
    name: brand.name,
    colors: { ...brand.colors },
    font_family: brand.fontFamily,
    logo: logoFile === null ? null : assetRef(logoFile),
  };

  const pictures = input.pictures ?? new Map();
  const filesByBriefPath = new Map([...pictures].map(([briefPath, { png }]) => [briefPath, pictureFile(png)]));
  const pictureSizes: PictureSizes = new Map(
    [...pictures].map(([briefPath, { widthPx, heightPx }]) => [filesByBriefPath.get(briefPath)?.path ?? '', { width: widthPx, height: heightPx }]),
  );

  // The brief's subtitle belongs under its title, so it goes on the first title slide.
  const subtitleSlideIndex = brief.slides.findIndex((slide) => slide.kind === 'title');
  const slides = brief.slides.map((slide, index) =>
    slideElements(layOutSlide(slide, index === subtitleSlideIndex ? brief.subtitle : undefined, brand.fontFamily, brief.facts), index + 1, filesByBriefPath),
  );
  const issues = slides.flatMap((elements, index) => drawingIssues(elements, index + 1, deckBrand, pictureSizes));
  if (issues.length > 0) {
    return { status: 'refused', issues };
  }

  const briefSha256 = sha256Hex(briefBytes);
  // Two paths in the brief can lead to the same picture, which is then one file.
  const pictureFiles = [...new Map([...filesByBriefPath.values()].map((file) => [file.path, file])).values()];
  const deck = parseDeck({
    schema_version: CURRENT_SCHEMA_VERSION,
    id: deckIdOf(briefSha256, slides.flat()),
    source: {
      format: 'brief',
      filename: input.briefFileName,
      sha256: briefSha256,
      title: brief.title,
      ...(brief.viewer === undefined ? {} : { viewer: brief.viewer }),
      facts: brief.facts,
    },
    brand: deckBrand,
    units: slides.map((elements, index) => ({
      id: `unit_${index + 1}`,
      index: index + 1,
      kind: 'slide',
      element_ids: elements.map((element) => element.id),
      ...(brief.slides[index]?.kind === 'code_beside_picture' ? { speaker_notes: CODE_IS_NOT_BEHAVIOUR } : {}),
    })),
    elements: Object.fromEntries(slides.flat().map((element) => [element.id, element])),
  });
  return { status: 'made', deck, logoFile, pictureFiles };
}

// The planner gives a slide's notes to the model beside its text.
export const CODE_IS_NOT_BEHAVIOUR =
  'The code shows what is written in a file, not what the app did. Say what the app did only by citing the observation of the picture, and explain the code by citing the code.';

function pictureFile(png: Uint8Array): PictureFile {
  return { path: `assets/${sha256Hex(png)}.png`, png };
}

function assetRef(file: PictureFile): AssetRef {
  return { sha256: sha256Hex(file.png), media_type: 'image/png', path: file.path, url: null };
}

// The id says which brief the deck is from, and which pictures of the app its slides show: words
// planned for one picture may be false beside another, so that plan must not fit. The brand is
// not part of it, so a plan stays usable when only the look changes.
function deckIdOf(briefSha256: string, elements: VisualElement[]): string {
  const pictureHashes = elements.filter((element) => element.role === 'picture').map((element) => element.content_hash);
  const contentSha256 = pictureHashes.length === 0 ? briefSha256 : sha256Hex([briefSha256, ...pictureHashes].join('\n'));
  return `deck_${contentSha256.slice(0, 16)}`;
}

// deck.json's text. The text context of a slide is worked out from its elements whenever a deck
// is read (parseDeck), so it is not written: a stored copy would be wrong after an edit.
export function deckJsonText(deck: Deck): string {
  const units = deck.units.map(({ text_context: _derived, ...unit }) => unit);
  return JSON.stringify({ ...deck, units }, null, 2) + '\n';
}

type FilesByBriefPath = ReadonlyMap<string, PictureFile>;

function slideElements(placed: PlacedElement[], slideNumber: number, files: FilesByBriefPath): VisualElement[] {
  return placed.map((one, index) => elementOf(one, slideNumber, index, files));
}

export function elementOf(placed: PlacedElement, slideNumber: number, index: number, files: FilesByBriefPath = new Map()): VisualElement {
  const base = {
    id: `el_${slideNumber}_${index + 1}`,
    role: placed.role,
    bbox: frameRect(placed.box),
    z_order: index,
    source_ref: { slide: slideNumber },
    raster: null,
    text: null,
    table: null,
    native_chart: null,
    analysis: null,
    evidence: [],
    featurability: null,
    // A heading, a kicker or a subtitle cites no fact; the brief has no field for one.
    ...(placed.factIds.length > 0 ? { fact_ids: [...new Set(placed.factIds)] } : {}),
  };
  switch (placed.role) {
    case 'chart': {
      const { unit, categories, values } = placed.chart;
      const nativeChart = { chart_type: 'bar', categories, series: [{ values }], ...(unit === null ? {} : { y_axis: { label: unit } }) };
      return { ...base, kind: 'chart', native_chart: nativeChart, content_hash: sha256Hex(JSON.stringify(nativeChart)) };
    }
    case 'code': {
      // 'code_output' and not 'text': the planner then takes the code whole, character for
      // character, as one piece of evidence, where it would cut a text into sentences.
      const language = placed.language === undefined ? {} : { code_language: placed.language };
      return { ...base, ...language, kind: 'code_output', text: placed.text, content_hash: sha256Hex(placed.text) };
    }
    case 'side_code':
      return { ...base, code_language: placed.label, kind: 'code_output', text: placed.text, content_hash: sha256Hex(placed.text) };
    case 'picture': {
      const file = files.get(placed.briefPath);
      // Without its file the element has no picture, and drawing it is refused below.
      const raster = file === undefined ? null : assetRef(file);
      // The sentence under the picture is part of its content, so the hash is of both.
      return { ...base, kind: 'image', text: placed.text, raster, content_hash: sha256Hex(JSON.stringify([raster?.sha256 ?? null, placed.text])) };
    }
    default:
      return { ...base, kind: 'text', text: placed.text, content_hash: sha256Hex(placed.text) };
  }
}

// The slide is drawn once here, for its refusals only, so a brief that cannot be drawn never
// becomes a deck. The `update` command asks the same of a slide it has changed.
export function drawingIssues(elements: VisualElement[], slideNumber: number, brand: DeckBrand, pictureSizes: PictureSizes): DeckIssue[] {
  const result = drawUnit(elements, brand, pictureSizes);
  if (result.status === 'drawn') {
    return [];
  }
  return result.problems.map(({ code, name, problem }) => ({ code, message: `Slide ${slideNumber}, ${name} ${problem}` }));
}

function sha256Hex(bytes: Uint8Array | string): string {
  return createHash('sha256').update(bytes).digest('hex');
}
