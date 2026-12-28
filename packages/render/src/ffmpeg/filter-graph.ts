// The builder: a typed run plan -> FFmpeg's argument list and filter graph (D17). The only free
// strings in the graph are file paths, escaped in escape.ts; all text drawn on the video is read
// by `drawtext` from files with expansion turned off, so it is never parsed as graph syntax.
import { join } from 'node:path';
import { audioChains, audioOutputArgs, clipInputArgs } from './audio-steps.ts';
import { drawingChain } from './drawing-steps.ts';
import { escapeFilterPath } from './escape.ts';
import { presenterChain, presenterInputArgs } from './presenter-steps.ts';
import type { CameraStep, Corners, FfmpegRunPlan, Overlay, SceneSteps } from './run-plan.ts';

// A number as FFmpeg reads it. String() gives the shortest form that reads back exactly
// (0.1, 1e-7); -0 becomes '0'. NaN or Infinity in a graph is a bug, so it throws.
export function formatNumber(value: number): string {
  if (!Number.isFinite(value)) {
    throw new Error(`cannot write ${value} into a filter graph`);
  }
  if (Object.is(value, -0)) {
    return '0';
  }
  return String(value);
}

// The graph's label for a scene's finished frames.
function sceneLabel(sceneIndex: number): string {
  return `[s${sceneIndex}]`;
}

// The HD colour rule (bt709) in the usual limited range. FFmpeg would otherwise convert the
// picture with the SD rule, while a player reads an HD video with the HD one: green 0,160,80
// came back as 0,137,77. `setparams` writes the rule on the frames, and x264 writes it in the file.
const TO_VIDEO_COLOURS =
  'scale=out_color_matrix=bt709:out_range=tv,format=yuv420p,setparams=range=tv:color_primaries=bt709:color_trc=bt709:colorspace=bt709';

// Fit the picture onto the canvas once. This is done in RGB (gbrp), so that the canvas colour is
// converted by the same rule as the picture: `pad` has a rule of its own for video colours.
function pictureChain(input: number, scene: SceneSteps, plan: FfmpegRunPlan): string {
  const fit = scene.fit;
  const scale = `scale=${fit.width}:${fit.height}:flags=bicubic`;
  const pad = `pad=${plan.width}:${plan.height}:${fit.x}:${fit.y}:color=${plan.canvasColor}`;
  return `[${input}:v]${scale},format=gbrp,${pad}`;
}

// The scene's slide as one frame of the canvas's size, in the video's colours: its picture, or
// the slide drawn from the manifest's instructions (also in RGB, so both use one colour rule).
function slideChain(scene: SceneSteps, sceneIndex: number, plan: FfmpegRunPlan, textDir: string): string {
  const source = scene.source;
  const slide = source.kind === 'picture' ? pictureChain(source.input, scene, plan) : drawingChain(source.drawing, sceneIndex, plan, textDir);
  return `${slide},setsar=1,${TO_VIDEO_COLOURS}`;
}

// A scene's steps share one `perspective` filter. Each `perspective` keeps a table of 8 bytes
// per pixel (17 MB at 1080p) for the whole run, so one per step took 2.4 GB at 100 steps and
// 8.5 GB at 400 (measured). With one per scene, more steps take no more memory.
//
// A still step is drawn once and the drawing repeated, because drawing is the slow part (about
// 33 ms a frame at 1080p). A moving step is drawn on every frame. So a step has two starting
// points: its first drawing, and its first frame of the scene.
interface PlacedStep {
  step: CameraStep;
  firstDrawing: number;
  firstFrame: number;
}

interface PlacedScene {
  steps: PlacedStep[];
  drawingCount: number;
  frameCount: number;
}

function placeSteps(steps: CameraStep[]): PlacedScene {
  const placed: PlacedStep[] = [];
  let drawingCount = 0;
  let frameCount = 0;
  for (const step of steps) {
    placed.push({ step, firstDrawing: drawingCount, firstFrame: frameCount });
    drawingCount += step.kind === 'still' ? 1 : step.frames;
    frameCount += step.frames;
  }
  return { steps: placed, drawingCount, frameCount };
}

// An FFmpeg expression that gives, for each drawing, the value of the step it belongs to.
// `drawing` is the expression for the drawing's number, from 0. The steps are halved at each
// `if`, because FFmpeg refuses an expression nested more than about 100 deep.
function valueByStep(drawing: string, steps: PlacedStep[], valueOf: (placed: PlacedStep) => string): string {
  const middle = Math.floor(steps.length / 2);
  const middleStep = steps[middle];
  if (middleStep === undefined) {
    throw new Error('a scene must have at least one camera step');
  }
  if (steps.length === 1) {
    return valueOf(middleStep);
  }
  const earlier = valueByStep(drawing, steps.slice(0, middle), valueOf);
  const later = valueByStep(drawing, steps.slice(middle), valueOf);
  return `if(lt(${drawing},${middleStep.firstDrawing}),${earlier},${later})`;
}

// The edges of the source window, each a number or an FFmpeg expression.
interface WindowEdges {
  left: string;
  top: string;
  right: string;
  bottom: string;
}

function stillEdges(corners: Corners): WindowEdges {
  return { left: formatNumber(corners.x0), top: formatNumber(corners.y0), right: formatNumber(corners.x3), bottom: formatNumber(corners.y3) };
}

// `perspective` counts its frames from 1 (the first is evaluated with in = 1, measured).
const DRAWING_IN_PERSPECTIVE = 'in-1';

// A field moving in a straight line: (from + delta * k / frames), where k counts drawings from
// the step's first. A field that does not move is just its number. A negative delta is written
// '+-', which FFmpeg reads.
function linearExpression(from: number, to: number, frames: number, firstDrawing: number): string {
  const delta = to - from;
  if (delta === 0) {
    return formatNumber(from);
  }
  return `(${formatNumber(from)}+${formatNumber(delta)}*(in-${firstDrawing + 1})/${frames})`;
}

// The arithmetic is stillCorners' (lower.ts), written as an FFmpeg expression.
function moveEdges(step: Extract<CameraStep, { kind: 'move' }>, firstDrawing: number, plan: FfmpegRunPlan): WindowEdges {
  const zoom = linearExpression(step.from.zoom, step.to.zoom, step.frames, firstDrawing);
  const x = linearExpression(step.from.x, step.to.x, step.frames, firstDrawing);
  const y = linearExpression(step.from.y, step.to.y, step.frames, firstDrawing);
  const left = `(${x}*${plan.width}-(1-1/${zoom})/2)`;
  const top = `(${y}*${plan.height}-(1-1/${zoom})/2)`;
  return { left, top, right: `(${left}+${plan.width}/${zoom})`, bottom: `(${top}+${plan.height}/${zoom})` };
}

function stepEdges(placed: PlacedStep, plan: FfmpegRunPlan): WindowEdges {
  const step = placed.step;
  return step.kind === 'still' ? stillEdges(step.corners) : moveEdges(step, placed.firstDrawing, plan);
}

function cameraFilter(steps: PlacedStep[], plan: FfmpegRunPlan): string {
  // Quoted so the option parser takes each expression whole.
  const edge = (name: keyof WindowEdges): string => `'${valueByStep(DRAWING_IN_PERSPECTIVE, steps, (placed) => stepEdges(placed, plan)[name])}'`;
  const left = edge('left');
  const top = edge('top');
  const right = edge('right');
  const bottom = edge('bottom');
  const corners = `x0=${left}:y0=${top}:x1=${right}:y1=${top}:x2=${left}:y2=${bottom}:x3=${right}:y3=${bottom}`;
  return `perspective=${corners}:sense=source:eval=frame`;
}

// Turns the drawings into the scene's frames. Each drawing gets the number of the frame it first
// shows as its timestamp (in 1/30 s), and `fps` repeats a drawing until the next one's timestamp.
// One drawing more than needed is stamped with the scene's end, so the last still is repeated up
// to there; `trim` then cuts that extra one off.
function timingFilters(scene: PlacedScene): string {
  const framesAhead = valueByStep('N', scene.steps, (placed) => String(placed.firstFrame - placed.firstDrawing));
  const isExtraDrawing = `eq(N,${scene.drawingCount})`;
  const timestamp = `if(${isExtraDrawing},${scene.frameCount},N+${framesAhead})`;
  return `settb=1/30,setpts='${timestamp}',fps=30,trim=end_frame=${scene.frameCount}`;
}

function sceneChain(scene: SceneSteps, sceneIndex: number, plan: FfmpegRunPlan, textDir: string): string {
  const placed = placeSteps(scene.steps);
  // `loop` gives the picture itself and then `loop` repeats: one per drawing, and the extra one.
  const repeatPicture = `loop=loop=${placed.drawingCount}:size=1:start=0`;
  const filters = [slideChain(scene, sceneIndex, plan, textDir), repeatPicture, cameraFilter(placed.steps, plan), timingFilters(placed)];
  const slideFrames = filters.join(',');
  const sceneFrames = scene.presenter === undefined ? slideFrames : presenterChain(slideFrames, scene.presenter, sceneIndex);
  return `${sceneFrames}${sceneLabel(sceneIndex)}`;
}

// Frames of the whole video, inclusive; `n` is the frame number after concat.
function enableOption(overlay: Overlay): string {
  if (overlay.firstFrame === null || overlay.lastFrame === null) {
    return '';
  }
  return `:enable='between(n,${overlay.firstFrame},${overlay.lastFrame})'`;
}

function overlayFilter(overlay: Overlay, fontPath: string, textDir: string): string {
  if (overlay.kind === 'band') {
    const box = `x=${overlay.x}:y=${overlay.y}:w=${overlay.width}:h=${overlay.height}`;
    return `drawbox=${box}:color=${overlay.color}@${formatNumber(overlay.opacity)}:t=fill${enableOption(overlay)}`;
  }
  const textPath = join(textDir, overlay.textFile);
  // FFmpeg measures the drawn line (text_w, kerning included) and places it on the anchor.
  const x = overlay.anchor === 'center' ? `${overlay.anchorX}-text_w/2` : `${overlay.anchorX}-text_w`;
  const source = `fontfile=${escapeFilterPath(fontPath)}:textfile=${escapeFilterPath(textPath)}:expansion=none`;
  const look = `fontsize=${overlay.fontSizePx}:fontcolor=${overlay.color}@${formatNumber(overlay.opacity)}`;
  return `drawtext=${source}:${look}:x=${x}:y=${overlay.baselineY}:y_align=baseline${enableOption(overlay)}`;
}

export function buildFilterGraph(plan: FfmpegRunPlan, fontPath: string, textDir: string): string {
  const parts = plan.scenes.map((scene, sceneIndex) => sceneChain(scene, sceneIndex, plan, textDir));
  const joinedLabels = plan.scenes.map((_, sceneIndex) => sceneLabel(sceneIndex));
  // The joined frames are numbered again: `concat` works a scene's length out from its frames'
  // timestamps, which gives 0 for a scene of one frame.
  const concat = `${joinedLabels.join('')}concat=n=${joinedLabels.length}:v=1:a=0,settb=1/30,setpts=N`;
  const overlays = plan.overlays.map((overlay) => overlayFilter(overlay, fontPath, textDir));
  const tail = [concat, ...overlays].join(',');
  parts.push(`${tail}[video]`);
  if (plan.audio !== undefined) {
    parts.push(...audioChains(plan.audio, plan.picturePaths.length));
  }
  return parts.join(';');
}

// How the graph file is handed to FFmpeg. The graph is too long for one argument (a 40-scene
// graph is 294 KB; Linux allows 128 KiB per argument), so it always goes in a file.
// `-filter_complex_script` is FFmpeg 6's option; 7.0 added `-/filter_complex <file>` and 7.1
// deprecated the old name, so the form is chosen from the installed version.
export type GraphFileOption = '-filter_complex_script' | '-/filter_complex';

// The version as `ffmpeg -version` prints it. Release builds print '6.1.1-3ubuntu5', '7.1' or
// '7.1.1-static'; builds from a git tag add an 'n' ('n7.1.1'). Builds from git master print
// 'N-121000-g1234abcd' or a date with 'git' in it; master is later than 7.x, so those read as 7.
// Anything else gives null: the caller refuses rather than guessing.
const RELEASE_VERSION = /^n?(\d+)\./;

export function graphFileOptionFor(ffmpegVersion: string): GraphFileOption | null {
  const releaseMatch = RELEASE_VERSION.exec(ffmpegVersion);
  if (releaseMatch?.[1] !== undefined) {
    const majorVersion = Number(releaseMatch[1]);
    return majorVersion >= 7 ? '-/filter_complex' : '-filter_complex_script';
  }
  const isGitMasterBuild = ffmpegVersion.startsWith('N-') || ffmpegVersion.includes('git');
  if (isGitMasterBuild) {
    return '-/filter_complex';
  }
  return null;
}

export interface InvocationPaths {
  // All absolute.
  picturePaths: string[];
  // One per clip in the plan's audio; left out for a silent video.
  clipPaths?: string[];
  // One per scene with a presenter; left out when there is none.
  presenterPaths?: string[];
  fontPath: string;
  textDir: string;
  graphPath: string;
  outputPath: string;
}

export interface FfmpegInvocation {
  args: string[];
  filterGraph: string;
  // The text files and the graph file, to be written before FFmpeg runs.
  files: { path: string; content: string }[];
}

export function buildFfmpegInvocation(plan: FfmpegRunPlan, paths: InvocationPaths, graphOption: GraphFileOption = '-filter_complex_script'): FfmpegInvocation {
  const filterGraph = buildFilterGraph(plan, paths.fontPath, paths.textDir);
  // 'file:' makes FFmpeg read each path as a plain file, even one that starts with a
  // protocol name or a dash. '-f image2 -pattern_type none' makes the image reader open that
  // one file: by default it reads '%d' in a name as a numbered pattern (job%d -> job1), so it
  // could open a file the job-folder check never saw. `loop` still repeats the one frame.
  const inputs = paths.picturePaths.flatMap((picturePath) => ['-f', 'image2', '-pattern_type', 'none', '-i', `file:${picturePath}`]);
  const clipInputs = plan.audio === undefined ? [] : clipInputArgs(plan.audio, paths.clipPaths ?? []);
  const presenterInputs = presenterInputArgs(plan.presenterPaths ?? [], paths.presenterPaths ?? []);
  const audioOutput = plan.audio === undefined ? ['-an'] : audioOutputArgs(plan.audio);
  const encoder = plan.encoder;
  const args = [
    // No reading from standard input, errors only, never overwrite.
    '-nostdin',
    '-hide_banner',
    '-loglevel',
    'error',
    '-n',
    ...inputs,
    ...clipInputs,
    ...presenterInputs,
    graphOption,
    paths.graphPath,
    '-map',
    '[video]',
    ...audioOutput,
    '-c:v',
    encoder.encoder,
    '-preset',
    encoder.preset,
    '-crf',
    String(encoder.crf),
    '-tune',
    encoder.tune,
    '-pix_fmt',
    encoder.pixelFormat,
    // Without -r 30, concat's output ran at 25 frames a second (measured).
    '-r',
    '30',
    // The index at the front, so a browser can start playing before the whole file arrives.
    '-movflags',
    '+faststart',
    '-f',
    'mp4',
    `file:${paths.outputPath}`,
  ];
  // drawtext starts a new line at a line break, so each file must hold exactly one line. The
  // compiler already guarantees it; checking here keeps the rule true where it matters.
  for (const textFile of plan.textFiles) {
    if (/[\n\r]/.test(textFile.text)) {
      throw new Error(`the text file ${textFile.name} holds a line break; each drawn text must be one line`);
    }
  }
  const textFiles = plan.textFiles.map((textFile) => ({ path: join(paths.textDir, textFile.name), content: textFile.text }));
  const files = [...textFiles, { path: paths.graphPath, content: filterGraph }];
  return { args, filterGraph, files };
}
