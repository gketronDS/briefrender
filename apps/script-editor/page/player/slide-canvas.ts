// A scene's slide, drawn once at the size of the video and then only looked at by the camera, as
// FFmpeg does it. The places come from frame-pixels.ts, which the render uses too.
import type { ManifestScene, RenderManifest, SlideDrawing } from '../../../../packages/contracts/src/render-manifest.ts';
import { drawingPixels, pictureFit } from '../../../../packages/render/src/frame-pixels.ts';
import type { PixelBox } from '../../../../packages/render/src/frame-pixels.ts';

export const VIDEO_SIZE = { width: 1920, height: 1080 } as const;

// The page's name for a font file. It is not the font's own name, so that a font of the same name
// on this computer is never used instead.
export function fontFamily(fontFile: string): string {
  return `player ${fontFile}`;
}

export function setFont(context: CanvasRenderingContext2D, fontFile: string, sizePx: number): void {
  context.font = `${sizePx}px "${fontFamily(fontFile)}"`;
  context.textBaseline = 'alphabetic';
  // Letters set as close as the font wants, as FFmpeg does. Left to itself, Chrome does not always.
  context.fontKerning = 'normal';
}

// One line of text. `x` is its left edge, its middle or its right edge. A line begins on a whole
// pixel, as FFmpeg's does: half a pixel further along, every letter would look a little different.
export function fillLine(context: CanvasRenderingContext2D, text: string, align: 'left' | 'center' | 'right', x: number, baselineY: number): void {
  const partBeforeX = { left: 0, center: 0.5, right: 1 }[align];
  const left = Math.floor(x - context.measureText(text).width * partBeforeX);
  context.textAlign = 'left';
  context.fillText(text, left, baselineY);
}

function fillFrame(context: CanvasRenderingContext2D, color: string): void {
  context.fillStyle = color;
  context.fillRect(0, 0, VIDEO_SIZE.width, VIDEO_SIZE.height);
}

// The loaded pictures of a scene, by their path in the manifest.
export type LoadedPictures = ReadonlyMap<string, ImageBitmap>;

function drawPicture(context: CanvasRenderingContext2D, picture: ImageBitmap | undefined, box: PixelBox | null | undefined): void {
  if (picture !== undefined && box != null) {
    context.drawImage(picture, box.x, box.y, box.width, box.height);
  }
}

function drawInstructions(context: CanvasRenderingContext2D, drawing: SlideDrawing, loaded: LoadedPictures): void {
  const pixels = drawingPixels(drawing, VIDEO_SIZE);
  fillFrame(context, pixels.backgroundColor);
  for (const box of pixels.boxes) {
    context.fillStyle = box.color;
    context.fillRect(box.x, box.y, box.width, box.height);
  }
  for (const line of pixels.texts) {
    setFont(context, line.fontFile, line.fontSizePx);
    context.fillStyle = line.color;
    fillLine(context, line.text, line.align, line.x, line.baselineY);
  }
  for (const [index, { picture }] of (drawing.pictures ?? []).entries()) {
    drawPicture(context, loaded.get(picture.path), pixels.pictures[index]);
  }
  if (drawing.logo !== null) {
    drawPicture(context, loaded.get(drawing.logo.picture.path), pixels.logo);
  }
}

export function drawSlideOnce(manifest: RenderManifest, scene: ManifestScene, loaded: LoadedPictures): HTMLCanvasElement {
  const canvas = document.createElement('canvas');
  canvas.width = VIDEO_SIZE.width;
  canvas.height = VIDEO_SIZE.height;
  const context = canvas.getContext('2d', { alpha: false });
  if (context === null) {
    throw new Error('This browser has no room for the picture. Close other tabs, then press Play again.');
  }
  // Pictures are scaled here once, so the slow and careful way costs nothing.
  context.imageSmoothingQuality = 'high';
  if (scene.drawing !== undefined) {
    drawInstructions(context, scene.drawing, loaded);
  } else if (scene.picture !== undefined) {
    fillFrame(context, manifest.canvas_color);
    drawPicture(context, loaded.get(scene.picture.path), pictureFit(scene.picture_rect, VIDEO_SIZE));
  }
  return canvas;
}
