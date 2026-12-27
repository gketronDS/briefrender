// Slides that FFmpeg draws itself, with its `color`, `drawbox`, `drawtext` and `overlay`
// filters: from the manifest's fractions to whole pixels (lowerDrawing), and from there to
// their piece of the filter graph (drawingChain).
import { join } from 'node:path';
import type { SlideDrawing } from '../../../contracts/src/render-manifest.ts';
import { DRAWING_FONT_FOLDER } from '../slide/drawing-fonts.ts';
import { escapeFilterPath } from './escape.ts';
import type { DrawingSteps, FfmpegRunPlan } from './run-plan.ts';

interface Size {
  width: number;
  height: number;
}

export interface TextFile {
  name: string;
  text: string;
}

// '#rrggbb' (the manifest) to '0xrrggbb' (FFmpeg's colour syntax).
export function ffmpegColor(hexColor: string): string {
  return `0x${hexColor.slice(1)}`;
}

// Both edges are rounded, not the width, so boxes that touch still touch. At least one pixel:
// drawbox reads a width or height of 0 as "the whole picture".
function pixelBox(rect: { x: number; y: number; w: number; h: number }, size: Size) {
  const x = Math.round(rect.x * size.width);
  const y = Math.round(rect.y * size.height);
  const right = Math.round((rect.x + rect.w) * size.width);
  const bottom = Math.round((rect.y + rect.h) * size.height);
  return { x, y, width: Math.max(right - x, 1), height: Math.max(bottom - y, 1) };
}

function sceneTextFileName(sceneIndex: number, lineIndex: number): string {
  return `scene-${String(sceneIndex + 1).padStart(2, '0')}-${String(lineIndex + 1).padStart(3, '0')}.txt`;
}

// Adds one text file per line to `textFiles`.
export function lowerDrawing(drawing: SlideDrawing, logoInput: number, sceneIndex: number, size: Size, textFiles: TextFile[]): DrawingSteps {
  const texts = drawing.texts.map((text, lineIndex) => {
    const textFile = sceneTextFileName(sceneIndex, lineIndex);
    textFiles.push({ name: textFile, text: text.text });
    return {
      textFile,
      fontFile: text.font_file,
      fontSizePx: Math.round(text.font_size * size.height),
      align: text.align,
      x: Math.round(text.x * size.width),
      baselineY: Math.round(text.baseline_y * size.height),
      color: ffmpegColor(text.color),
    };
  });
  return {
    backgroundColor: ffmpegColor(drawing.background_color),
    boxes: drawing.rectangles.map((rectangle) => ({ ...pixelBox(rectangle, size), color: ffmpegColor(rectangle.color) })),
    texts,
    logo: drawing.logo === null ? null : { input: logoInput, ...pixelBox(drawing.logo.rect, size) },
  };
}

function textFilter(text: DrawingSteps['texts'][number], textDir: string): string {
  const fontPath = escapeFilterPath(join(DRAWING_FONT_FOLDER, text.fontFile));
  const textPath = escapeFilterPath(join(textDir, text.textFile));
  // FFmpeg measures the drawn line (text_w, kerning included) to centre it.
  const x = text.align === 'center' ? `${text.x}-text_w/2` : String(text.x);
  return `drawtext=fontfile=${fontPath}:textfile=${textPath}:expansion=none:fontsize=${text.fontSizePx}:fontcolor=${text.color}:x=${x}:y=${text.baselineY}:y_align=baseline`;
}

// The slide as one frame of the canvas's size. Everything is drawn in RGB, so the brand's
// colours are exact here; the graph converts to the video's colours once, after this.
// `color` makes frames for 0.03 s at 30 a second: a single frame, for `loop` to repeat. Its rate
// must be the video's: `concat` adds a frame's own length to the scene, so a frame a second long
// made each scene end a second late (measured).
export function drawingChain(drawing: DrawingSteps, sceneIndex: number, plan: Pick<FfmpegRunPlan, 'width' | 'height'>, textDir: string): string {
  const filters = [
    `color=c=${drawing.backgroundColor}:s=${plan.width}x${plan.height}:r=30:d=0.03`,
    'format=rgb24',
    ...drawing.boxes.map((box) => `drawbox=x=${box.x}:y=${box.y}:w=${box.width}:h=${box.height}:color=${box.color}:t=fill`),
    ...drawing.texts.map((text) => textFilter(text, textDir)),
  ];
  const slide = filters.join(',');
  const logo = drawing.logo;
  if (logo === null) {
    return slide;
  }
  // d<scene> is the slide without its logo, l<scene> the scaled logo.
  const slideLabel = `[d${sceneIndex}]`;
  const logoLabel = `[l${sceneIndex}]`;
  const scaledLogo = `[${logo.input}:v]scale=${logo.width}:${logo.height}:flags=bicubic,format=rgba${logoLabel}`;
  return `${slide}${slideLabel};${scaledLogo};${slideLabel}${logoLabel}overlay=x=${logo.x}:y=${logo.y}:format=rgb`;
}
