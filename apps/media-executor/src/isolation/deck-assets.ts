// Every stored picture a deck names: slide pictures, pictures on slides, and a brand's logo.
import type { AssetRef, Deck } from '../../../../packages/contracts/src/deck.ts';

export function deckAssets(deck: Deck): AssetRef[] {
  const slidePictures = deck.units.map((unit) => unit.background);
  const picturesOnSlides = Object.values(deck.elements).map((element) => element.raster);
  const logo = deck.brand?.logo ?? null;
  return [...slidePictures, ...picturesOnSlides, logo].filter((asset) => asset !== null);
}
