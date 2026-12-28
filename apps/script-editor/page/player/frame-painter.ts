// Draws one frame of the video, layer by layer. What is where is decided by frame-at.ts and
// frame-pixels.ts, which the render uses too; this file only puts it on a canvas.
import type { RenderManifest } from '../../../../packages/contracts/src/render-manifest.ts';
import { frameAt } from '../../../../packages/render/src/frame-at.ts';
import type { FrameView } from '../../../../packages/render/src/frame-at.ts';
import { captionPixels, presenterPixels, watermarkPixels } from '../../../../packages/render/src/frame-pixels.ts';
import type { PixelBox } from '../../../../packages/render/src/frame-pixels.ts';
import { fillLine, setFont, VIDEO_SIZE } from './slide-canvas.ts';

interface FrameToPaint {
  context: CanvasRenderingContext2D;
  manifest: RenderManifest;
  view: FrameView;
  slide: CanvasImageSource;
  // The camera picture that belongs to the frame, in its own size. Null when there is none to show.
  face: CanvasImageSource | null;
}

// The part of the slide that the camera sees, over the whole frame.
function paintSlide({ context, view, slide }: FrameToPaint): void {
  const { width, height } = VIDEO_SIZE;
  const shown = view.shownRect;
  // The simple smoothing between four neighbouring pixels, which FFmpeg's `perspective` does too.
  context.imageSmoothingQuality = 'low';
  context.drawImage(slide, shown.x * width, shown.y * height, shown.w * width, shown.h * height, 0, 0, width, height);
}

// The speaker's face, which the camera moves of the slide do not move.
function paintFace({ context, view, face }: FrameToPaint): void {
  if (view.presenter === null || face === null) {
    return;
  }
  const { source, target } = presenterPixels(view.presenter, VIDEO_SIZE);
  // FFmpeg's `bicubic` looks at every pixel when it makes a picture smaller. Of the browser's kinds
  // 'high' comes closest; 'low' skips pixels, and fine lines then flicker.
  context.imageSmoothingQuality = 'high';
  context.drawImage(face, source.x, source.y, source.width, source.height, target.x, target.y, target.width, target.height);
}

function paintBand(context: CanvasRenderingContext2D, band: PixelBox, color: string, opacity: number): void {
  context.globalAlpha = opacity;
  context.fillStyle = color;
  context.fillRect(band.x, band.y, band.width, band.height);
  context.globalAlpha = 1;
}

function paintCaption({ context, manifest, view }: FrameToPaint): void {
  if (view.caption === null || !manifest.captions.burned_in) {
    return;
  }
  const style = manifest.captions.style;
  const caption = captionPixels(view.caption, VIDEO_SIZE);
  paintBand(context, caption.band, style.band_color, style.band_opacity);
  setFont(context, manifest.font.file_name, caption.fontSizePx);
  context.fillStyle = style.text_color;
  for (const line of caption.lines) {
    fillLine(context, line.text, 'center', line.centerX, line.baselineY);
  }
}

function paintWatermark({ context, manifest, view }: FrameToPaint): void {
  if (view.watermark === null) {
    return;
  }
  const watermark = watermarkPixels(view.watermark, VIDEO_SIZE);
  paintBand(context, watermark.band, '#000000', view.watermark.bandOpacity);
  setFont(context, manifest.font.file_name, watermark.fontSizePx);
  context.fillStyle = '#ffffff';
  context.globalAlpha = view.watermark.textOpacity;
  fillLine(context, view.watermark.text, 'right', watermark.rightX, watermark.baselineY);
  context.globalAlpha = 1;
}

// From the back to the front.
const LAYERS: readonly ((frame: FrameToPaint) => void)[] = [paintSlide, paintFace, paintCaption, paintWatermark];

export function paintFrame(
  context: CanvasRenderingContext2D,
  manifest: RenderManifest,
  frame: number,
  slide: CanvasImageSource,
  face: CanvasImageSource | null,
): void {
  const view = frameAt(manifest, frame);
  LAYERS.forEach((paintLayer) => paintLayer({ context, manifest, view, slide, face }));
}
