// The builder: a typed run plan -> FFmpeg's argument list and filter graph (D17). The only free
// strings in the graph are file paths, escaped in escape.ts; all text drawn on the video is read
// by `drawtext` from files with expansion turned off, so it is never parsed as graph syntax.
import { join } from 'node:path';
import { audioChains, audioOutputArgs, clipInputArgs } from './audio-steps.ts';
import { escapeFilterPath } from './escape.ts';
import type { CameraStep, Corners, FfmpegRunPlan, Overlay, SceneSteps } from './run-plan.ts';
import type { Viewport } from '../../../contracts/src/render-manifest.ts';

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

// The graph's labels: c<scene>_<step> is a camera step's copy of the fitted picture,
// w<scene>_<step> its frames.
function cameraLabel(sceneIndex: number, stepIndex: number): string {
  return `[c${sceneIndex}_${stepIndex}]`;
}
function stepLabel(sceneIndex: number, stepIndex: number): string {
  return `[w${sceneIndex}_${stepIndex}]`;
}

// Fit the picture onto the canvas once, then split it into one copy per camera step.
function fitChain(scene: SceneSteps, sceneIndex: number, plan: FfmpegRunPlan): string {
  const fit = scene.fit;
  const scale = `scale=${fit.width}:${fit.height}:flags=bicubic`;
  const pad = `pad=${plan.width}:${plan.height}:${fit.x}:${fit.y}:color=${plan.canvasColor}`;
  const labels = scene.steps.map((_, stepIndex) => cameraLabel(sceneIndex, stepIndex)).join('');
  const split = scene.steps.length === 1 ? '' : `,split=${scene.steps.length}`;
  return `[${sceneIndex}:v]${scale},${pad},setsar=1,format=yuv420p${split}${labels}`;
}

function cornerOptions(corners: { x0: string; y0: string; x1: string; y1: string; x2: string; y2: string; x3: string; y3: string }): string {
  const { x0, y0, x1, y1, x2, y2, x3, y3 } = corners;
  return `x0=${x0}:y0=${y0}:x1=${x1}:y1=${y1}:x2=${x2}:y2=${y2}:x3=${x3}:y3=${y3}`;
}

// `loop` repeats the one picture frame; then every frame gets the 1/30 time base and its own
// number as timestamp. Without settb the PNG's 1/25 time base made timestamps collide and
// frames were lost (2,065 of 2,076, measured).
function repeatFrames(frames: number): string {
  return `loop=loop=${frames - 1}:size=1:start=0,settb=1/30,setpts=N`;
}

// A still step: the window is computed once (eval=init) on the single picture, then repeated.
function stillStep(step: { frames: number; corners: Corners }): string {
  const c = step.corners;
  const corners = cornerOptions({
    x0: formatNumber(c.x0),
    y0: formatNumber(c.y0),
    x1: formatNumber(c.x1),
    y1: formatNumber(c.y1),
    x2: formatNumber(c.x2),
    y2: formatNumber(c.y2),
    x3: formatNumber(c.x3),
    y3: formatNumber(c.y3),
  });
  return `perspective=${corners}:sense=source:eval=init,${repeatFrames(step.frames)}`;
}

// A field moving in a straight line: (from + delta * (in-1) / frames). `perspective` counts
// frames from 1 (frame k is evaluated with in = k + 1, measured), hence (in-1). A field that
// does not move is just its number. A negative delta is written '+-', which FFmpeg reads.
function linearExpression(from: number, to: number, frames: number): string {
  const delta = to - from;
  if (delta === 0) {
    return formatNumber(from);
  }
  return `(${formatNumber(from)}+${formatNumber(delta)}*(in-1)/${frames})`;
}

// A moving step: the picture is repeated first, then the window is computed on every frame.
// The corner arithmetic is stillCorners' (lower.ts), written as an FFmpeg expression.
function moveStep(step: { frames: number; from: Viewport; to: Viewport }, plan: FfmpegRunPlan): string {
  const zoom = linearExpression(step.from.zoom, step.to.zoom, step.frames);
  const x = linearExpression(step.from.x, step.to.x, step.frames);
  const y = linearExpression(step.from.y, step.to.y, step.frames);
  const left = `(${x}*${plan.width}-(1-1/${zoom})/2)`;
  const top = `(${y}*${plan.height}-(1-1/${zoom})/2)`;
  const right = `(${left}+${plan.width}/${zoom})`;
  const bottom = `(${top}+${plan.height}/${zoom})`;
  // Quoted so the option parser takes each expression whole.
  const corners = cornerOptions({
    x0: `'${left}'`,
    y0: `'${top}'`,
    x1: `'${right}'`,
    y1: `'${top}'`,
    x2: `'${left}'`,
    y2: `'${bottom}'`,
    x3: `'${right}'`,
    y3: `'${bottom}'`,
  });
  return `${repeatFrames(step.frames)},perspective=${corners}:sense=source:eval=frame`;
}

function stepChain(step: CameraStep, sceneIndex: number, stepIndex: number, plan: FfmpegRunPlan): string {
  const body = step.kind === 'still' ? stillStep(step) : moveStep(step, plan);
  return `${cameraLabel(sceneIndex, stepIndex)}${body}${stepLabel(sceneIndex, stepIndex)}`;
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
  const parts: string[] = [];
  const joinedLabels: string[] = [];
  plan.scenes.forEach((scene, sceneIndex) => {
    parts.push(fitChain(scene, sceneIndex, plan));
    scene.steps.forEach((step, stepIndex) => {
      parts.push(stepChain(step, sceneIndex, stepIndex, plan));
      joinedLabels.push(stepLabel(sceneIndex, stepIndex));
    });
  });
  const concat = `${joinedLabels.join('')}concat=n=${joinedLabels.length}:v=1:a=0`;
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
