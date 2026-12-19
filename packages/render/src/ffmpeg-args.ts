// SPIKE for the first demo; the planned render step replaces it.
//
// Turns a small typed description of the export into FFmpeg's argument list (D17,
// shortened). One FFmpeg process makes the whole video (D15): each scene's slide
// picture is fitted on the canvas colour, the camera runs per frame through
// `zoompan`, the scenes are joined with `concat`, and caption lines are drawn with
// `drawtext`, each line read from its own text file (no text in the graph).
//
// Only options that exist unchanged in FFmpeg 6.1, 7 and 8 are used: no
// `-filter_complex_script`, no `-vsync` (use `-fps_mode`).
import { FPS } from './camera.ts';
import type { CameraSegment, FitRect } from './camera.ts';

export const CANVAS_COLOUR = '0x1a1a2e';
// zoompan moves its window in whole input pixels. Working on a canvas twice the
// output size halves that step, which keeps slow pans from visibly stepping.
export const SUPERSAMPLE = 2;

export interface SceneInput {
  picturePath: string;
  // Where the picture sits on the canvas (canvas = output size x SUPERSAMPLE).
  fitOnCanvas: FitRect;
  frameCount: number;
  segments: CameraSegment[];
}

// One drawn caption line: its text file, its position in its cue, and its frames.
export interface CaptionLine {
  textFile: string;
  lineIndex: number;
  lineCount: number;
  startFrame: number;
  endFrame: number;
}

export interface ExportDescription {
  width: number;
  height: number;
  fontFile: string;
  scenes: SceneInput[];
  captionLines: CaptionLine[];
  totalFrames: number;
  outputPath: string;
}

// Caption look (D12, values picked by eye at phone size): sizes as fractions of
// the frame height so a small test render looks the same, only smaller.
export interface CaptionLayout {
  fontSize: number;
  boxBorder: number;
  lineStep: number;
  bottomMargin: number;
}

export function captionLayout(height: number): CaptionLayout {
  const fontSize = Math.max(8, Math.round(height * 0.048));
  return {
    fontSize,
    boxBorder: Math.round(fontSize * 0.32),
    lineStep: Math.round(fontSize * 1.45),
    bottomMargin: Math.round(height * 0.06),
  };
}

export function buildFfmpegArgs(job: ExportDescription): string[] {
  const inputArgs = job.scenes.flatMap((scene) => ['-i', scene.picturePath]);
  return [
    '-nostdin',
    '-hide_banner',
    '-loglevel',
    'error',
    '-y',
    ...inputArgs,
    '-filter_complex',
    buildFilterGraph(job),
    '-map',
    '[out]',
    '-an',
    '-c:v',
    'libx264',
    '-preset',
    'veryfast',
    '-crf',
    '20',
    '-pix_fmt',
    'yuv420p',
    '-r',
    String(FPS),
    '-fps_mode',
    'cfr',
    '-frames:v',
    String(job.totalFrames),
    '-movflags',
    '+faststart',
    // The output goes to a temporary name without an .mp4 ending, so say the format.
    '-f',
    'mp4',
    job.outputPath,
  ];
}

export function buildFilterGraph(job: ExportDescription): string {
  const sceneChains = job.scenes.map((scene, index) => sceneChain(scene, index, job.width, job.height));
  const sceneLabels = job.scenes.map((_scene, index) => `[s${index}]`).join('');
  const join = `${sceneLabels}concat=n=${job.scenes.length}:v=1:a=0[joined]`;
  const layout = captionLayout(job.height);
  const textFilters = job.captionLines.map((line) => drawtextFilter(line, job, layout));
  const finish = ['[joined]' + [...textFilters, 'format=yuv420p'].join(',') + '[out]'];
  return [...sceneChains, join, ...finish].join(';');
}

// Fit the picture (never squashed), pad it onto the canvas colour, then run the
// camera. zoompan makes `d` output frames from the one input picture.
function sceneChain(scene: SceneInput, index: number, width: number, height: number): string {
  const canvasWidth = width * SUPERSAMPLE;
  const canvasHeight = height * SUPERSAMPLE;
  const fit = scene.fitOnCanvas;
  const filters = [
    `scale=${fit.width}:${fit.height}`,
    'setsar=1',
    `pad=${canvasWidth}:${canvasHeight}:${fit.x}:${fit.y}:color=${CANVAS_COLOUR}`,
    `zoompan=z='${segmentExpression(scene.segments, 'zoom')}'` +
      `:x='iw*(${segmentExpression(scene.segments, 'x')})'` +
      `:y='ih*(${segmentExpression(scene.segments, 'y')})'` +
      `:d=${scene.frameCount}:s=${width}x${height}:fps=${FPS}`,
    'setsar=1',
  ];
  return `[${index}:v]${filters.join(',')}[s${index}]`;
}

// A nested if() over zoompan's output frame number `on`: inside a segment the value
// moves in a straight line from its start to its end value (D8, `linear`).
export function segmentExpression(segments: CameraSegment[], field: 'zoom' | 'x' | 'y'): string {
  const last = segments[segments.length - 1];
  if (last === undefined) {
    return field === 'zoom' ? '1' : '0';
  }
  let expression = linearPiece(last, field);
  for (let index = segments.length - 2; index >= 0; index -= 1) {
    const segment = segments[index] as CameraSegment;
    expression = `if(lt(on,${segment.endFrame}),${linearPiece(segment, field)},${expression})`;
  }
  return expression;
}

function linearPiece(segment: CameraSegment, field: 'zoom' | 'x' | 'y'): string {
  const from = segment.from[field];
  const to = segment.to[field];
  if (from === to) {
    return number(from);
  }
  const length = segment.endFrame - segment.startFrame;
  return `${number(from)}+(${number(to - from)})*(on-${segment.startFrame})/${length}`;
}

// One caption line, centred, white on a translucent dark box. `n` counts the
// frames of the joined video, so the cue frames are used as they are.
function drawtextFilter(line: CaptionLine, job: ExportDescription, layout: CaptionLayout): string {
  const linesBelow = line.lineCount - line.lineIndex;
  const top = job.height - layout.bottomMargin - linesBelow * layout.lineStep;
  const options = [
    `fontfile=${escapeOptionValue(job.fontFile)}`,
    `textfile=${escapeOptionValue(line.textFile)}`,
    'expansion=none',
    `fontsize=${layout.fontSize}`,
    'fontcolor=white',
    'box=1',
    'boxcolor=black@0.78',
    `boxborderw=${layout.boxBorder}`,
    `x=(w-text_w)/2`,
    `y=${top}`,
    `enable='between(n,${line.startFrame},${line.endFrame - 1})'`,
  ];
  return `drawtext=${options.join(':')}`;
}

// A file path as one filter option value. FFmpeg reads a graph in two passes: the
// option value is unescaped once (\ ' : are special), then the graph text once more
// (\ ' [ ] , ; are special). Escaping for both, in that order, keeps any path intact.
export function escapeOptionValue(value: string): string {
  const optionLevel = value.replace(/[\\':]/g, (character) => `\\${character}`);
  return optionLevel.replace(/[\\'[\],;]/g, (character) => `\\${character}`);
}

function number(value: number): string {
  return Number(value.toFixed(6)).toString();
}
