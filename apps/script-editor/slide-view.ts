// What the page shows for a scene's slide: the deck's picture, or for a brief's slide the same
// drawing instructions that `render` gives FFmpeg, in the same whole pixels of a 1080p frame.
import type { Deck, SourceUnit } from '../../packages/contracts/src/deck.ts';
import type { PlacedPicture, SlideDrawing } from '../../packages/contracts/src/render-manifest.ts';
import type { Scene } from '../../packages/contracts/src/video-plan.ts';
import type { PictureSize } from '../../packages/render/src/compile-manifest.ts';
import { OUTPUT_SIZES } from '../../packages/render/src/ffmpeg/run-plan.ts';
import { drawingPixels } from '../../packages/render/src/frame-pixels.ts';
import type { PixelBox } from '../../packages/render/src/frame-pixels.ts';
import { missingSlidePicture, pictureUnreadable, unknownUnit } from '../../packages/render/src/render-issues.ts';
import type { RenderIssue } from '../../packages/render/src/render-issues.ts';
import { drawScene, isDrawnUnit, usableBrand } from '../../packages/render/src/scene-drawing.ts';
import type { UsableBrand } from '../../packages/render/src/scene-drawing.ts';
import type { JobFileList } from './job-file-list.ts';
import { fontAddress } from './page-files.ts';
import type { DrawnSlideView, PictureOnSlide, SlideView } from './script-types.ts';

export interface SlideSource {
  deck: Deck;
  // By path. A picture that is missing, not a PNG or outside the job folder is not in it.
  pictureSizes: ReadonlyMap<string, PictureSize>;
  files: JobFileList;
}

export function drawnSlideView(drawing: SlideDrawing, files: JobFileList): DrawnSlideView {
  const size = OUTPUT_SIZES['1080p'];
  const { backgroundColor, boxes, texts, pictures, logo } = drawingPixels(drawing, size);
  const onSlide = (placed: PlacedPicture | undefined | null, box: PixelBox | null | undefined): PictureOnSlide[] => {
    return placed == null || box == null ? [] : [{ url: files.addPicture(placed.picture.path, placed.picture.sha256), ...box }];
  };
  return {
    ...size,
    backgroundColor,
    boxes,
    texts: texts.map(({ fontFile, ...text }) => ({ ...text, fontUrl: fontAddress(fontFile) })),
    // drawingPixels gives one box for each placed picture, in the same order.
    pictures: pictures.flatMap((box, index) => onSlide(drawing.pictures?.[index], box)),
    logo: onSlide(drawing.logo, logo)[0] ?? null,
  };
}

function withoutPicture(found: RenderIssue[]): SlideView {
  return { kind: 'none', reason: found.map((issue) => issue.message).join(' ') };
}

function pictureView(scene: Scene, unit: SourceUnit, { pictureSizes, files }: SlideSource): SlideView {
  const path = unit.background?.path ?? null;
  if (unit.background === null || path === null) {
    return withoutPicture([missingSlidePicture(scene.id, unit.id)]);
  }
  if (!pictureSizes.has(path)) {
    return withoutPicture([pictureUnreadable(scene.id, unit.id, path)]);
  }
  return { kind: 'picture', url: files.addPicture(path, unit.background.sha256) };
}

// Gives a function, so that the brand (font and logo) is checked once for all scenes.
export function slideReader(source: SlideSource): (scene: Scene, unit: SourceUnit | undefined) => SlideView {
  const { deck, pictureSizes, files } = source;
  const brandIssues: RenderIssue[] = [];
  const usable: UsableBrand | null = deck.brand === undefined ? null : usableBrand(deck.brand, pictureSizes, brandIssues);
  return (scene, unit) => {
    if (unit === undefined) {
      return withoutPicture([unknownUnit(scene.id, scene.source_unit_id)]);
    }
    if (!isDrawnUnit(deck, unit)) {
      return pictureView(scene, unit, source);
    }
    const found = [...brandIssues];
    const drawn = usable === null ? null : drawScene(scene, unit, deck, usable, pictureSizes, found);
    return drawn === null ? withoutPicture(found) : { kind: 'drawing', drawing: drawnSlideView(drawn.drawing, files) };
  };
}
