// What the page shows for a scene's slide: the deck's picture, or for a brief's slide the same
// drawing instructions that `render` gives FFmpeg, in the same whole pixels of a 1080p frame.
import type { Deck, SourceUnit } from '../../packages/contracts/src/deck.ts';
import type { SlideDrawing } from '../../packages/contracts/src/render-manifest.ts';
import type { Scene } from '../../packages/contracts/src/video-plan.ts';
import type { PictureSize } from '../../packages/render/src/compile-manifest.ts';
import { lowerDrawing } from '../../packages/render/src/ffmpeg/drawing-steps.ts';
import type { TextFile } from '../../packages/render/src/ffmpeg/drawing-steps.ts';
import { OUTPUT_SIZES } from '../../packages/render/src/ffmpeg/run-plan.ts';
import { missingSlidePicture, pictureUnreadable, unknownUnit } from '../../packages/render/src/render-issues.ts';
import type { RenderIssue } from '../../packages/render/src/render-issues.ts';
import { drawScene, isDrawnUnit, usableBrand } from '../../packages/render/src/scene-drawing.ts';
import type { UsableBrand } from '../../packages/render/src/scene-drawing.ts';
import type { JobFileList } from './job-file-list.ts';
import { fontAddress } from './page-files.ts';
import type { DrawnSlideView, SlideView } from './script-types.ts';

export interface SlideSource {
  deck: Deck;
  // By path. A picture that is missing, not a PNG or outside the job folder is not in it.
  pictureSizes: ReadonlyMap<string, PictureSize>;
  files: JobFileList;
}

// FFmpeg writes a colour as '0xRRGGBB', a page as '#RRGGBB'.
function pageColor(ffmpegColor: string): string {
  return `#${ffmpegColor.slice(2)}`;
}

export function drawnSlideView(drawing: SlideDrawing, files: JobFileList): DrawnSlideView {
  const size = OUTPUT_SIZES['1080p'];
  const textFiles: TextFile[] = [];
  const steps = lowerDrawing(drawing, 0, 0, size, textFiles);
  const logoPicture = drawing.logo?.picture;
  const logo = steps.logo === null || logoPicture === undefined ? null : { ...steps.logo, url: files.addPicture(logoPicture.path, logoPicture.sha256) };
  return {
    ...size,
    backgroundColor: pageColor(steps.backgroundColor),
    boxes: steps.boxes.map((box) => ({ ...box, color: pageColor(box.color) })),
    // lowerDrawing puts one entry in textFiles for each text, in the same order.
    texts: steps.texts.map(({ fontFile, fontSizePx, align, x, baselineY, color }, index) => ({
      text: textFiles[index]?.text ?? '',
      fontUrl: fontAddress(fontFile),
      fontSizePx,
      color: pageColor(color),
      align,
      x,
      baselineY,
    })),
    logo: logo === null ? null : { url: logo.url, x: logo.x, y: logo.y, width: logo.width, height: logo.height },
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
    const drawn = usable === null ? null : drawScene(scene, unit, deck, usable, found);
    return drawn === null ? withoutPicture(found) : { kind: 'drawing', drawing: drawnSlideView(drawn.drawing, files) };
  };
}
