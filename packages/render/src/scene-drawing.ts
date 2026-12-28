// The compiler's step for a deck unit that has no picture: its elements become a drawing. The
// brand (font and logo) is the same for every scene, so it is checked once for the video.
import type { Deck, DeckBrand, SourceUnit, VisualElement } from '../../contracts/src/deck.ts';
import type { DrawingFont, SlideDrawing } from '../../contracts/src/render-manifest.ts';
import type { Scene } from '../../contracts/src/video-plan.ts';
import * as issues from './render-issues.ts';
import type { RenderIssue } from './render-issues.ts';
import { drawingFontPin } from './slide/drawing-fonts.ts';
import { drawUnit, frameRect, MAX_ELEMENTS, MAX_PICTURE_SIDE_PX } from './slide/draw-unit.ts';
import type { PictureSizes } from './slide/draw-unit.ts';
import { logoBox } from './slide/layout.ts';
import { isSupportedFamily } from './slide/text-fit.ts';
import type { FontFace } from './slide/text-fit.ts';

// Whether the unit is meant to be drawn: a slide of a deck with a brand, with elements and no
// picture. (A picture is always used when there is one.)
export function isDrawnUnit(deck: Deck, unit: SourceUnit): boolean {
  return deck.brand !== undefined && unit.background === null && unit.element_ids.length > 0;
}

export interface UsableBrand {
  brand: DeckBrand;
  logo: SlideDrawing['logo'];
}

// Null when the font or the logo cannot be used; the reason is added to `found`.
export function usableBrand(
  brand: DeckBrand,
  pictureSizes: PictureSizes,
  found: RenderIssue[],
): UsableBrand | null {
  if (!isSupportedFamily(brand.font_family)) {
    found.push(issues.unsupportedSlideFont(brand.font_family));
    return null;
  }
  if (brand.logo === null) {
    return { brand, logo: null };
  }
  const { path, sha256 } = brand.logo;
  // The command measures only paths inside the job folder, so an unsafe path has no size here.
  const size = path === null ? undefined : pictureSizes.get(path);
  const isUsable = size !== undefined && [size.width, size.height].every((side) => Number.isInteger(side) && side >= 1 && side <= MAX_PICTURE_SIDE_PX);
  if (path === null || size === undefined || !isUsable || !/^[0-9a-f]{64}$/.test(sha256)) {
    found.push(issues.logoUnreadable(path ?? '', MAX_PICTURE_SIDE_PX));
    return null;
  }
  const picture = { path, sha256, width_px: size.width, height_px: size.height };
  return { brand, logo: { picture, rect: frameRect(logoBox(size.width, size.height)) } };
}

// The paths of the pictures placed on a drawn slide, as deck.json gives them.
export function placedPicturePaths(deck: Deck, unit: SourceUnit): string[] {
  if (!isDrawnUnit(deck, unit)) {
    return [];
  }
  // A unit that lists more elements is refused when it is drawn (drawScene).
  return unit.element_ids.slice(0, MAX_ELEMENTS).flatMap((elementId) => {
    const element = Object.hasOwn(deck.elements, elementId) ? deck.elements[elementId] : undefined;
    const path = element?.role === 'picture' ? element.raster?.path : null;
    return path === null || path === undefined ? [] : [path];
  });
}

export interface SceneDrawing {
  drawing: SlideDrawing;
  faces: Set<FontFace>;
}

export function drawScene(scene: Scene, unit: SourceUnit, deck: Deck, usable: UsableBrand, pictureSizes: PictureSizes, found: RenderIssue[]): SceneDrawing | null {
  // Counted before the ids are looked up, so a hostile list of ids is one problem, not thousands.
  const elementCount = unit.element_ids.length;
  if (elementCount > MAX_ELEMENTS) {
    found.push(issues.tooManyElements(scene.id, elementCount, MAX_ELEMENTS));
    return null;
  }
  const elements: VisualElement[] = [];
  for (const elementId of unit.element_ids) {
    if (Object.hasOwn(deck.elements, elementId)) {
      elements.push(deck.elements[elementId] as VisualElement);
    } else {
      found.push(issues.undefinedElement(scene.id, elementId));
    }
  }
  if (elements.length < elementCount) {
    return null;
  }
  const result = drawUnit(elements, usable.brand, pictureSizes);
  if (result.status === 'refused') {
    found.push(...result.problems.map((problem) => issues.elementNotDrawable(scene.id, problem)));
    return null;
  }
  return { drawing: { ...result.drawing, logo: usable.logo }, faces: result.faces };
}

// Every font the drawings use, once, in the order of their names.
export function drawingFonts(faces: Iterable<FontFace>): DrawingFont[] {
  const pins = [...new Set(faces)].map(drawingFontPin);
  return pins.sort((first, second) => (first.file_name < second.file_name ? -1 : 1));
}
