// A PDF -> a deck: one part per page, with a picture of the page and its texts as elements that
// narration can cite. Charts and photos on a page are in its picture but are not read.
import { parseDeck } from '../../../../packages/contracts/src/deck.ts';
import type { AssetRef, VisualElement } from '../../../../packages/contracts/src/deck.ts';
import type { SourceGap } from '../../../../packages/contracts/src/source-gaps.ts';
import type { DecomposeResult } from '../decompose-pptx.ts';
import { DeckReadError } from '../errors.ts';
import { sha256Hex, storeAsset } from '../pptx/assets.ts';
import { readPngSize } from '../slide-images.ts';
import { pageRegions, readPageLayouts } from './page-text.ts';
import type { TextBlock } from './page-text.ts';
import { readPdf } from './poppler.ts';
import type { PopplerTools } from './poppler.ts';

const MAX_PDF_BYTES = 100 * 1024 * 1024;

export interface DecomposePdfOptions {
  // Page pictures go to `<outputDir>/assets/`.
  outputDir: string;
  // Default true. False leaves every background null; such a deck cannot be rendered.
  renderSlideImages?: boolean;
  tools?: Partial<PopplerTools>;
}

export async function decomposePdf(bytes: Uint8Array, filename: string, options: DecomposePdfOptions): Promise<DecomposeResult> {
  if (bytes.length > MAX_PDF_BYTES) {
    throw new DeckReadError('too_large', `the PDF is larger than ${MAX_PDF_BYTES / 1024 / 1024} MB`);
  }
  const content = await readPdf(bytes, options.renderSlideImages ?? true, options.tools);
  const pages = readPageLayouts(content.layoutFile, content.rotations).map(pageRegions);

  // Everything was read and checked, so files can be written.
  const backgrounds: AssetRef[] = [];
  for (const png of content.pagePictures ?? []) {
    backgrounds.push(await storeAsset(options.outputDir, png, 'image/png'));
  }

  const elementsOfPages = pages.map((regions, index) => regions.map((region, order) => textElement(region, index + 1, order)));
  const gaps = pages.flatMap((regions, index) => (regions.length === 0 ? [gapWithoutText(index + 1)] : []));
  const sha256 = sha256Hex(bytes);
  const deck = parseDeck({
    id: `deck_${sha256.slice(0, 16)}`,
    source: { format: 'pdf', filename, sha256, ...(gaps.length > 0 ? { gaps } : {}) },
    units: pages.map((regions, index) => ({
      id: `unit_${index + 1}`,
      index: index + 1,
      kind: 'page',
      background: backgrounds[index] ?? null,
      element_ids: (elementsOfPages[index] ?? []).map((element) => element.id),
      text_context: regions.map((region) => region.text).join('\n'),
      speaker_notes: '',
    })),
    elements: Object.fromEntries(elementsOfPages.flat().map((element) => [element.id, element])),
  });
  return { deck, slideImages: describedPictures(content.pagePictures, backgrounds) };
}

function textElement(region: TextBlock, pageNumber: number, order: number): VisualElement {
  return {
    id: `el_${pageNumber}_${order + 1}`,
    kind: 'text',
    bbox: { x: region.left, y: region.top, w: region.right - region.left, h: region.bottom - region.top },
    z_order: order,
    source_ref: { page: pageNumber },
    content_hash: sha256Hex(region.text),
    raster: null,
    text: region.text,
    table: null,
    native_chart: null,
    analysis: null,
    evidence: [],
    featurability: null,
    citable: true,
  };
}

function gapWithoutText(pageNumber: number): SourceGap {
  const place = `page ${pageNumber}`;
  return { place, code: 'page_without_text', reason: `${place} has no text that can be read, so narration can say nothing sure about it` };
}

// Pages can differ in size; the first page's is given.
function describedPictures(pictures: Uint8Array[] | null, images: AssetRef[]): DecomposeResult['slideImages'] {
  const first = pictures?.[0];
  if (first === undefined) {
    return { status: 'skipped' };
  }
  const size = readPngSize(first);
  return { status: 'rendered', images, widthPx: size?.width ?? 0, heightPx: size?.height ?? 0 };
}
