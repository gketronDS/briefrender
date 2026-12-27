// Draws one frame of the video, layer by layer. What is where is decided by frame-at.ts and
// frame-pixels.ts, which the render uses too; this file only puts it on a canvas.
import type { RenderManifest } from '../../../../packages/contracts/src/render-manifest.ts';
import { frameAt } from '../../../../packages/render/src/frame-at.ts';
import type { FrameView } from '../../../../packages/render/src/frame-at.ts';
import { captionPixels, watermarkPixels } from '../../../../packages/render/src/frame-pixels.ts';
import type { PixelBox } from '../../../../packages/render/src/frame-pixels.ts';
import { setFont, VIDEO_SIZE } from './slide-canvas.ts';

interface FrameToPaint {
  context: CanvasRenderingContext2D;
  manifest: RenderManifest;
  view: FrameView;
  slide: CanvasImageSource;
}

// The part of the slide that the camera sees, over the whole frame.
function paintSlide({ context, view, slide }: FrameToPaint): void {
  const { width, height } = VIDEO_SIZE;
  const shown = view.shownRect;
  // The simple smoothing between four neighbouring pixels, which FFmpeg's `perspective` does too.
  context.imageSmoothingQuality = 'low';
  context.drawImage(slide, shown.x * width, shown.y * height, shown.w * width, shown.h * height, 0, 0, width, height);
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
  context.textAlign = 'center';
  context.fillStyle = style.text_color;
  for (const line of caption.lines) {
    context.fillText(line.text, line.centerX, line.baselineY);
  }
}

function paintWatermark({ context, manifest, view }: FrameToPaint): void {
  if (view.watermark === null) {
    return;
  }
  const watermark = watermarkPixels(view.watermark, VIDEO_SIZE);
  paintBand(context, watermark.band, '#000000', view.watermark.bandOpacity);
  setFont(context, manifest.font.file_name, watermark.fontSizePx);
  context.textAlign = 'right';
  context.fillStyle = '#ffffff';
  context.globalAlpha = view.watermark.textOpacity;
  context.fillText(view.watermark.text, watermark.rightX, watermark.baselineY);
  context.globalAlpha = 1;
}

// From the back to the front.
const LAYERS: readonly ((frame: FrameToPaint) => void)[] = [paintSlide, paintCaption, paintWatermark];

export function paintFrame(context: CanvasRenderingContext2D, manifest: RenderManifest, frame: number, slide: CanvasImageSource): void {
  const view = frameAt(manifest, frame);
  LAYERS.forEach((paintLayer) => paintLayer({ context, manifest, view, slide }));
}
