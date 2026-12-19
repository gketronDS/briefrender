// The whole first stage: a .pptx deck to a Deck, plus one picture per slide.
// The Deck is built first (buildDeck reads, checks and parses the whole deck
// before writing anything), so a refused deck throws a DeckReadError before any
// file is written and before any program is started.
import type { AssetRef, Deck } from '../../../packages/contracts/src/deck.ts';
import { buildDeck } from './pptx/build-deck.ts';
import { renderSlideImages } from './slide-images.ts';
import type { SlideImagesResult, SlideImageTools } from './slide-images.ts';

export interface DecomposePptxOptions {
  // Extracted pictures and slide images go to `<outputDir>/assets/`.
  outputDir: string;
  // Default true. False leaves every background null and starts no program.
  renderSlideImages?: boolean;
  tools?: Partial<SlideImageTools>;
}

export interface DecomposeResult {
  deck: Deck;
  slideImages: SlideImagesResult;
}

export async function decomposePptx(bytes: Uint8Array, filename: string, options: DecomposePptxOptions): Promise<DecomposeResult> {
  const built = await buildDeck(bytes, filename, { outputDir: options.outputDir });

  const shouldRender = options.renderSlideImages ?? true;
  let slideImages: SlideImagesResult;
  if (shouldRender) {
    slideImages = await renderSlideImages(
      {
        pptxBytes: bytes,
        slideCount: built.deck.units.length,
        slideWidthEmu: built.slideWidthEmu,
        slideHeightEmu: built.slideHeightEmu,
        outputDir: options.outputDir,
      },
      options.tools,
    );
  } else {
    slideImages = { status: 'skipped' };
  }

  // Backgrounds are set only when every slide has its picture; otherwise they
  // stay null and `slideImages` says why.
  const deck = slideImages.status === 'rendered' ? withBackgrounds(built.deck, slideImages.images) : built.deck;
  return { deck, slideImages };
}

// A copy of the deck with unit i's background set to image i. renderSlideImages
// checked that there is exactly one image per unit, in slide order.
function withBackgrounds(deck: Deck, images: AssetRef[]): Deck {
  const units = deck.units.map((unit, index) => ({ ...unit, background: images[index] ?? null }));
  return { ...deck, units };
}
