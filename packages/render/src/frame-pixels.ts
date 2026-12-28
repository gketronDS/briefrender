// Fractions of the frame to whole pixels at an output size. This is the only place that rounds
// them: the FFmpeg lowering and the script editor's player both call it, so a box or a line of
// text is on the same pixel in the video and in the browser. It runs in the browser too, so it
// must import nothing but types at run time.
import type { Rect, SlideDrawing } from '../../contracts/src/render-manifest.ts';
import type { CaptionView, PresenterView, WatermarkView } from './frame-at.ts';

export interface PixelSize {
  width: number;
  height: number;
}

export interface PixelBox extends PixelSize {
  x: number;
  y: number;
}

// The place and the size are rounded each by itself.
function roundedBox(rect: Rect, size: PixelSize): PixelBox {
  return {
    x: Math.round(rect.x * size.width),
    y: Math.round(rect.y * size.height),
    width: Math.round(rect.w * size.width),
    height: Math.round(rect.h * size.height),
  };
}

// Both edges are rounded, not the width, so boxes that touch still touch. At least one pixel:
// FFmpeg's drawbox reads a width or height of 0 as "the whole picture".
function touchingBox(rect: Rect, size: PixelSize): PixelBox {
  const x = Math.round(rect.x * size.width);
  const y = Math.round(rect.y * size.height);
  const right = Math.round((rect.x + rect.w) * size.width);
  const bottom = Math.round((rect.y + rect.h) * size.height);
  return { x, y, width: Math.max(right - x, 1), height: Math.max(bottom - y, 1) };
}

// Where a slide's picture is scaled to on the canvas.
export function pictureFit(pictureRect: Rect, size: PixelSize): PixelBox {
  return roundedBox(pictureRect, size);
}

// To the nearest even number. The video stores one colour value for 2 x 2 pixels, so FFmpeg can
// cut and place a video picture only at even places; an odd one would move by a pixel there.
function nearestEven(value: number): number {
  return 2 * Math.round(value / 2);
}

function evenBox(rect: Rect, size: PixelSize): PixelBox {
  return {
    x: nearestEven(rect.x * size.width),
    y: nearestEven(rect.y * size.height),
    width: Math.max(nearestEven(rect.w * size.width), 2),
    height: Math.max(nearestEven(rect.h * size.height), 2),
  };
}

export interface PresenterPixels {
  // The part of the camera picture to take, in its own pixels.
  source: PixelBox;
  // Where it is scaled to on the frame.
  target: PixelBox;
}

export function presenterPixels(view: PresenterView, size: PixelSize): PresenterPixels {
  const cameraSize = { width: view.widthPx, height: view.heightPx };
  return { source: evenBox(view.crop, cameraSize), target: evenBox(view.rect, size) };
}

export interface DrawingPixels {
  backgroundColor: string;
  // Drawn first, then the texts, then the pictures, then the logo.
  boxes: (PixelBox & { color: string })[];
  texts: {
    text: string;
    // The name of a file in packages/render/fonts.
    fontFile: string;
    fontSizePx: number;
    align: 'left' | 'center';
    // The line's left edge, or its middle when it is centred.
    x: number;
    baselineY: number;
    color: string;
  }[];
  pictures: PixelBox[];
  logo: PixelBox | null;
}

export function drawingPixels(drawing: SlideDrawing, size: PixelSize): DrawingPixels {
  return {
    backgroundColor: drawing.background_color,
    boxes: drawing.rectangles.map((rectangle) => ({ ...touchingBox(rectangle, size), color: rectangle.color })),
    texts: drawing.texts.map((text) => ({
      text: text.text,
      fontFile: text.font_file,
      fontSizePx: Math.round(text.font_size * size.height),
      align: text.align,
      x: Math.round(text.x * size.width),
      baselineY: Math.round(text.baseline_y * size.height),
      color: text.color,
    })),
    pictures: (drawing.pictures ?? []).map((placed) => touchingBox(placed.rect, size)),
    logo: drawing.logo === null ? null : touchingBox(drawing.logo.rect, size),
  };
}

export interface CaptionPixels {
  band: PixelBox;
  fontSizePx: number;
  lines: { text: string; centerX: number; baselineY: number }[];
}

export function captionPixels(view: CaptionView, size: PixelSize): CaptionPixels {
  return {
    band: roundedBox(view.band, size),
    fontSizePx: Math.round(view.fontSize * size.height),
    lines: view.lines.map((line) => ({
      text: line.text,
      centerX: Math.round(line.centerX * size.width),
      baselineY: Math.round(line.baselineY * size.height),
    })),
  };
}

export interface WatermarkPixels {
  band: PixelBox;
  fontSizePx: number;
  // The text's right edge.
  rightX: number;
  baselineY: number;
}

export function watermarkPixels(view: WatermarkView, size: PixelSize): WatermarkPixels {
  return {
    band: roundedBox(view.band, size),
    fontSizePx: Math.round(view.fontSize * size.height),
    rightX: Math.round(view.rightX * size.width),
    baselineY: Math.round(view.baselineY * size.height),
  };
}
