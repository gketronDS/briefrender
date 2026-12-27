// Slides that FFmpeg draws itself, with its `color`, `drawbox`, `drawtext` and `overlay`
// filters: from the manifest to typed steps in whole pixels (lowerDrawing), and from there to
// their piece of the filter graph (drawingChain).
import { join } from 'node:path';
import type { SlideDrawing } from '../../../contracts/src/render-manifest.ts';
import { drawingPixels } from '../frame-pixels.ts';
import type { PixelSize } from '../frame-pixels.ts';
import { DRAWING_FONT_FOLDER } from '../slide/drawing-fonts.ts';
import { escapeFilterPath } from './escape.ts';
import type { DrawingSteps, FfmpegRunPlan, PictureStep } from './run-plan.ts';

export interface TextFile {
  name: string;
  text: string;
}

// '#rrggbb' (the manifest) to '0xrrggbb' (FFmpeg's colour syntax).
export function ffmpegColor(hexColor: string): string {
  return `0x${hexColor.slice(1)}`;
}

function sceneTextFileName(sceneIndex: number, lineIndex: number): string {
  return `scene-${String(sceneIndex + 1).padStart(2, '0')}-${String(lineIndex + 1).padStart(3, '0')}.txt`;
}

// Adds one text file per line to `textFiles`. `inputOf` gives a picture's place among FFmpeg's inputs.
export function lowerDrawing(drawing: SlideDrawing, inputOf: (path: string) => number, sceneIndex: number, size: PixelSize, textFiles: TextFile[]): DrawingSteps {
  const pixels = drawingPixels(drawing, size);
  const placedPictures = drawing.pictures ?? [];
  const texts = pixels.texts.map(({ text, color, ...place }, lineIndex) => {
    const textFile = sceneTextFileName(sceneIndex, lineIndex);
    textFiles.push({ name: textFile, text });
    return { ...place, textFile, color: ffmpegColor(color) };
  });
  return {
    backgroundColor: ffmpegColor(pixels.backgroundColor),
    boxes: pixels.boxes.map((box) => ({ ...box, color: ffmpegColor(box.color) })),
    texts,
    // drawingPixels gives one box for each placed picture, in the same order.
    pictures: pixels.pictures.map((box, index) => ({ input: inputOf(placedPictures[index]?.picture.path ?? ''), ...box })),
    logo: pixels.logo === null || drawing.logo === null ? null : { input: inputOf(drawing.logo.picture.path), ...pixels.logo },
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
  // Each picture is laid over what is drawn so far. The labels: d<scene> is the slide before its
  // logo, l<scene> the scaled logo; e<scene>_<n> and p<scene>_<n> are the same for a placed picture.
  let slide = filters.join(',');
  for (const [index, picture] of drawing.pictures.entries()) {
    slide = laidOver(slide, picture, `[e${sceneIndex}_${index}]`, `[p${sceneIndex}_${index}]`);
  }
  return drawing.logo === null ? slide : laidOver(slide, drawing.logo, `[d${sceneIndex}]`, `[l${sceneIndex}]`);
}

function laidOver(slide: string, picture: PictureStep, slideLabel: string, pictureLabel: string): string {
  const scaledPicture = `[${picture.input}:v]scale=${picture.width}:${picture.height}:flags=bicubic,format=rgba${pictureLabel}`;
  return `${slide}${slideLabel};${scaledPicture};${slideLabel}${pictureLabel}overlay=x=${picture.x}:y=${picture.y}:format=rgb`;
}
