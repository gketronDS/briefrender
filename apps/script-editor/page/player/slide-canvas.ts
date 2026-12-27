// A scene's slide, drawn once at the size of the video and then only looked at by the camera, as
// FFmpeg does it. The places come from frame-pixels.ts, which the render uses too.
import type { ManifestScene, RenderManifest, SlideDrawing } from '../../../../packages/contracts/src/render-manifest.ts';
import { drawingPixels, pictureFit } from '../../../../packages/render/src/frame-pixels.ts';

export const VIDEO_SIZE = { width: 1920, height: 1080 } as const;

// The page's name for a font file. It is not the font's own name, so that a font of the same name
// on this computer is never used instead.
export function fontFamily(fontFile: string): string {
  return `player ${fontFile}`;
}

export function setFont(context: CanvasRenderingContext2D, fontFile: string, sizePx: number): void {
  context.font = `${sizePx}px "${fontFamily(fontFile)}"`;
  context.textBaseline = 'alphabetic';
}

function fillFrame(context: CanvasRenderingContext2D, color: string): void {
  context.fillStyle = color;
  context.fillRect(0, 0, VIDEO_SIZE.width, VIDEO_SIZE.height);
}

function drawInstructions(context: CanvasRenderingContext2D, drawing: SlideDrawing, logo: ImageBitmap | null): void {
  const pixels = drawingPixels(drawing, VIDEO_SIZE);
  fillFrame(context, pixels.backgroundColor);
  for (const box of pixels.boxes) {
    context.fillStyle = box.color;
    context.fillRect(box.x, box.y, box.width, box.height);
  }
  for (const line of pixels.texts) {
    setFont(context, line.fontFile, line.fontSizePx);
    context.textAlign = line.align;
    context.fillStyle = line.color;
    context.fillText(line.text, line.x, line.baselineY);
  }
  if (pixels.logo !== null && logo !== null) {
    context.drawImage(logo, pixels.logo.x, pixels.logo.y, pixels.logo.width, pixels.logo.height);
  }
}

// `picture` is the scene's picture, or the logo of a drawing.
export function drawSlideOnce(manifest: RenderManifest, scene: ManifestScene, picture: ImageBitmap | null): HTMLCanvasElement {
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
    drawInstructions(context, scene.drawing, picture);
  } else if (picture !== null) {
    fillFrame(context, manifest.canvas_color);
    const fit = pictureFit(scene.picture_rect, VIDEO_SIZE);
    context.drawImage(picture, fit.x, fit.y, fit.width, fit.height);
  }
  return canvas;
}
