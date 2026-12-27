// The `render` command (step 3a): deck.json + plan.json in a job folder -> manifest.json,
// captions.vtt, captions.srt, video.mp4 and render-report.json in the same folder.
// It reads the inputs, measures the pictures, compiles the manifest, writes it and the caption
// files, exports the video with one FFmpeg run, and records how the video was made.
// With a voice.json (from the voice command) the video also gets the narration's audio.
// It never changes deck.json, plan.json or voice.json. When the plan run was recorded, counts of
// what was changed since the draft are added to its trace (see outcome-recording.ts); that is the
// only network call.
import { createHash, randomBytes } from 'node:crypto';
import { open, readdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import { parseDeck } from '../../../packages/contracts/src/deck.ts';
import type { Deck } from '../../../packages/contracts/src/deck.ts';
import { LONG_TEXT, printableLine, printableSentence } from '../../../packages/contracts/src/printable-text.ts';
import type { RenderManifest } from '../../../packages/contracts/src/render-manifest.ts';
import { parseVideoPlan } from '../../../packages/contracts/src/video-plan.ts';
import type { VideoPlan } from '../../../packages/contracts/src/video-plan.ts';
import { compileManifest, scenePicturePaths } from '../../../packages/render/src/compile-manifest.ts';
import type { PictureSize } from '../../../packages/render/src/compile-manifest.ts';
import { DEFAULT_ENCODER_SETTINGS, OUTPUT_SIZES } from '../../../packages/render/src/ffmpeg/run-plan.ts';
import type { OutputSizeName } from '../../../packages/render/src/ffmpeg/run-plan.ts';
import { CAPTION_FONT_PATH, loadCaptionFontMetrics } from '../../../packages/render/src/font-metrics.ts';
import { toSrt, toWebVtt } from '../../../packages/render/src/sidecars.ts';
import { exportVideo, findPictureProblem } from '../../media-executor/src/ffmpeg-export.ts';
import type { ExportResult } from '../../media-executor/src/ffmpeg-export.ts';
import type { FfmpegTools } from '../../media-executor/src/ffmpeg-tools.ts';
import { writeFileAtomically } from '../../media-executor/src/job-files.ts';
import { findJobPicture } from '../../media-executor/src/job-picture.ts';
import { readPngSize } from '../../media-executor/src/slide-images.ts';
import { loadVoiceTrack } from '../../media-executor/src/voice/voice-file.ts';
import type { VoiceEntry, VoiceTrack } from '../../media-executor/src/voice/voice-file.ts';
import { damageWarning } from '../../media-executor/src/voice/voice-issues.ts';
import type { CliIo } from './cli.ts';
import { firstProblem } from './input-problem.ts';
import { decideOutcomeTracing, readDraftToRecord, recordResult } from './outcome-recording.ts';
import type { OutcomeTracking } from './outcome-recording.ts';
import { interruptedExitCode } from './plan-command.ts';
import type { InterruptSignal, PlanEnvironment } from './plan-command.ts';

export const RENDER_USAGE_LINE = 'Usage: npm run cli -- render <folder> [--size 1080p|720p] [--no-burned-captions] [--watermark <text>] [--no-voice]';

const EXIT_OK = 0;
const EXIT_FAILED = 1;
const EXIT_USAGE = 2;

// The first line gives the full count; a damaged deck could have thousands of problems.
const MAX_PRINTED_ISSUES = 20;

const VIDEO_FILE = 'video.mp4';
const MANIFEST_FILE = 'manifest.json';
const REPORT_FILE = 'render-report.json';

export interface RenderArguments {
  folder: string;
  size: OutputSizeName;
  burnedCaptions: boolean;
  watermarkText: string | null;
  noVoice: boolean;
}

function isOutputSizeName(value: string): value is OutputSizeName {
  return Object.hasOwn(OUTPUT_SIZES, value);
}

// argv is what follows 'render'. A blank folder, a blank --watermark or an unknown size is
// bad usage (null), as is an unknown option.
export function parseRenderArguments(argv: string[]): RenderArguments | null {
  let parsed;
  try {
    parsed = parseArgs({
      args: argv,
      allowPositionals: true,
      options: {
        size: { type: 'string' },
        'no-burned-captions': { type: 'boolean' },
        watermark: { type: 'string' },
        'no-voice': { type: 'boolean' },
      },
    });
  } catch {
    return null;
  }
  const folder = parsed.positionals[0];
  if (parsed.positionals.length !== 1 || folder === undefined || folder.trim() === '') {
    return null;
  }
  const size = parsed.values.size ?? '1080p';
  if (!isOutputSizeName(size)) {
    return null;
  }
  const watermark = parsed.values.watermark;
  if (watermark !== undefined && watermark.trim() === '') {
    return null;
  }
  return {
    folder,
    size,
    burnedCaptions: parsed.values['no-burned-captions'] !== true,
    watermarkText: watermark ?? null,
    noVoice: parsed.values['no-voice'] === true,
  };
}

function fileErrorCode(error: unknown): string | null {
  if (error instanceof Error && 'code' in error && typeof error.code === 'string') {
    return error.code;
  }
  return null;
}

// Reads one JSON input. Returns the parsed value, or the sentence that says why it cannot.
export async function readInput<T>(path: string, label: 'deck' | 'plan', kind: string, parse: (raw: unknown) => T): Promise<{ value: T } | { problem: string }> {
  let text: string;
  try {
    text = await readFile(path, 'utf8');
  } catch (error) {
    const code = fileErrorCode(error);
    if (code === null) throw error;
    return { problem: `Cannot read ${label}: ${path} (${code})` };
  }
  try {
    return { value: parse(JSON.parse(text) as unknown) };
  } catch (error) {
    return { problem: `Cannot read ${label}: ${path} is not ${kind} (${firstProblem(error)})` };
  }
}

// A PNG gives its size in its first 24 bytes, so no more than that is read.
async function readPictureSize(path: string): Promise<PictureSize | null> {
  const file = await open(path, 'r');
  try {
    const header = Buffer.alloc(24);
    const { bytesRead } = await file.read(header, 0, header.length, 0);
    return readPngSize(new Uint8Array(header.subarray(0, bytesRead)));
  } finally {
    await file.close();
  }
}

// Each picture the plan's scenes show, measured from its PNG header. A picture that leads out of
// the job folder is not opened; its path goes in `outside`. A picture that cannot be read or is
// not a PNG is left out of `sizes`; the compiler then reports it as picture_unreadable.
export async function measurePictures(folder: string, deck: Deck, plan: VideoPlan): Promise<{ sizes: Map<string, PictureSize>; outside: string[] }> {
  const sizes = new Map<string, PictureSize>();
  const outside: string[] = [];
  for (const path of scenePicturePaths(deck, plan)) {
    try {
      const picture = await findJobPicture(folder, path);
      if (picture.status === 'outside') {
        outside.push(path);
      }
      const size = picture.status === 'found' ? await readPictureSize(picture.realPath) : null;
      if (size !== null) {
        sizes.set(path, size);
      }
    } catch {
      // Left out on purpose; see above.
    }
  }
  return { sizes, outside };
}

function temporaryPathFor(path: string): string {
  return `${path}.${randomBytes(6).toString('hex')}.tmp`;
}

// A render ended by kill -9 cannot clean up, so files under the temporary names above can stay in
// the job folder. The next render removes them, by their exact names: another file is not ours.
const TEMPORARY_FILE_NAME = /^(manifest\.json|captions\.vtt|captions\.srt|render-report\.json)\.[0-9a-f]{12}\.tmp$/;

async function removeLeftoverTemporaryFiles(folder: string): Promise<void> {
  for (const entry of await readdir(folder, { withFileTypes: true })) {
    if (entry.isFile() && TEMPORARY_FILE_NAME.test(entry.name)) {
      await rm(join(folder, entry.name), { force: true });
    }
  }
}

// Puts the new manifest and caption files in place of everything an earlier render left. The new
// files are first written in full under temporary names, so a full disk changes nothing. Then
// every old file goes, the video first, and only then do the new files get their names. So
// wherever this stops, no old video is left beside a new manifest.
async function replaceEarlierRender(folder: string, newFiles: { name: string; content: string }[]): Promise<void> {
  const staged = newFiles.map((file) => ({ ...file, temporaryPath: temporaryPathFor(join(folder, file.name)) }));
  try {
    for (const file of staged) {
      await writeFile(file.temporaryPath, file.content);
    }
    for (const name of [VIDEO_FILE, REPORT_FILE, ...newFiles.map((file) => file.name)]) {
      await rm(join(folder, name), { force: true });
    }
    for (const file of staged) {
      await rename(file.temporaryPath, join(folder, file.name));
    }
  } finally {
    for (const file of staged) {
      await rm(file.temporaryPath, { force: true });
    }
  }
}

function jsonText(value: unknown): string {
  return JSON.stringify(value, null, 2) + '\n';
}

function sha256Hex(text: string): string {
  return createHash('sha256').update(text).digest('hex');
}

// The report's `audio` key, only for a video with an audio track.
function audioReportJson(manifest: RenderManifest, maybeDamaged: VoiceEntry[]) {
  const track = manifest.audio_track;
  if (track === undefined) {
    return {};
  }
  const clipCount = manifest.scenes.filter((scene) => scene.audio !== undefined).length;
  const { codec, sample_rate_hz, channels, bitrate_kbps } = track;
  return { audio: { codec, sample_rate_hz, channels, bitrate_kbps, clip_count: clipCount, maybe_damaged_scenes: maybeDamaged.map((entry) => entry.scene_id) } };
}

// The build record (D19): which FFmpeg, which settings, and what came out. The encoder settings
// are the ones the export reports it used. Exported for its test.
export function reportJson(manifest: RenderManifest, manifestSha256: string, exported: Extract<ExportResult, { status: 'exported' }>, maybeDamaged: VoiceEntry[] = []) {
  const encoder = exported.encoder;
  return {
    format: 'briefrender-render-report/1',
    video: VIDEO_FILE,
    manifest: MANIFEST_FILE,
    manifest_sha256: manifestSha256,
    ffmpeg: { version: exported.build.version, configuration: exported.build.configuration },
    encoder: { name: encoder.encoder, preset: encoder.preset, crf: encoder.crf, tune: encoder.tune, pixel_format: encoder.pixelFormat },
    width: exported.probe.width,
    height: exported.probe.height,
    fps: 30,
    frames: exported.probe.frames,
    duration_seconds: exported.probe.frames / 30,
    wall_clock_seconds: Math.round(exported.wallClockMs) / 1000,
    file_size_bytes: exported.fileSizeBytes,
    burned_captions: manifest.captions.burned_in,
    watermark: manifest.watermark?.text ?? null,
    cue_count: manifest.captions.cues.length,
    ...audioReportJson(manifest, maybeDamaged),
  };
}

function manifestLines(manifest: RenderManifest, folder: string): string[] {
  const seconds = (manifest.total_frames / 30).toFixed(2);
  const cueCount = manifest.captions.cues.length;
  const captionMode = manifest.captions.burned_in ? 'burned in' : 'sidecar files only';
  return [
    `Manifest ${printableLine(manifest.plan_id)}: ${manifest.scenes.length} scenes, ${manifest.total_frames} frames (${seconds} s) at 30 fps`,
    `Captions: ${cueCount} cues, ${captionMode}`,
    `Wrote ${join(folder, MANIFEST_FILE)}, ${join(folder, 'captions.vtt')} and ${join(folder, 'captions.srt')}`,
  ];
}

function writeRefusal(io: CliIo, problems: string[]): void {
  io.stderr.write(`Cannot render: ${problems.length} problem(s) found. Nothing was written.\n`);
  for (const problem of problems.slice(0, MAX_PRINTED_ISSUES)) {
    io.stderr.write(`  ${problem}\n`);
  }
  if (problems.length > MAX_PRINTED_ISSUES) {
    io.stderr.write(`  and ${problems.length - MAX_PRINTED_ISSUES} more\n`);
  }
}

export interface RenderOptions {
  tools?: Partial<FfmpegTools>;
  // Registers a listener for the signals that end a program, as for the plan command. Without it
  // a signal ends this process at once, and FFmpeg goes on alone.
  onInterrupt?: PlanEnvironment['onInterrupt'];
  // Without it nothing is recorded.
  tracking?: OutcomeTracking;
}

// What the command says about the narration's audio, besides what the manifest holds.
interface VoiceNotes {
  // Null when the video has no voice.
  sceneCount: number | null;
  captionNotes: string[];
  maybeDamaged: VoiceEntry[];
}

// Writes the manifest and the caption files, exports the video and writes the report. Gives the
// exit code, or 'interrupted' when a signal stopped the export; the caller then says so.
async function writeRender(
  manifest: RenderManifest,
  voice: VoiceNotes,
  args: RenderArguments,
  io: CliIo,
  tools: Partial<FfmpegTools> | undefined,
  signal: AbortSignal,
): Promise<number | 'interrupted'> {
  const folder = args.folder;
  // The manifest and the caption files are correct without a video, so they are written first
  // and stay when the export fails. A video and report from an earlier render would not match
  // them, so both are removed first: after a failed export neither is left.
  // (A refused plan returned above, before anything was written or removed.)
  const manifestText = jsonText(manifest);
  const reportPath = join(folder, REPORT_FILE);
  try {
    await removeLeftoverTemporaryFiles(folder);
    await replaceEarlierRender(folder, [
      { name: MANIFEST_FILE, content: manifestText },
      { name: 'captions.vtt', content: toWebVtt(manifest) },
      { name: 'captions.srt', content: toSrt(manifest) },
    ]);
  } catch (error) {
    const code = fileErrorCode(error);
    if (code === null) throw error;
    io.stderr.write(`Cannot write output: ${folder} (${code})\n`);
    return EXIT_FAILED;
  }
  for (const line of manifestLines(manifest, folder)) {
    io.stdout.write(`${line}\n`);
  }
  if (voice.sceneCount !== null) {
    io.stdout.write(`Voice: ${voice.sceneCount} scenes have audio\n`);
  }
  for (const note of voice.captionNotes) {
    io.stderr.write(`${note}\n`);
  }
  for (const entry of voice.maybeDamaged) {
    io.stderr.write(`${damageWarning(entry.scene_id, entry.file)}\n`);
  }

  const size = OUTPUT_SIZES[args.size];
  const exportRequest = { jobFolder: folder, manifest, size, encoder: DEFAULT_ENCODER_SETTINGS, outputFileName: VIDEO_FILE, fontPath: CAPTION_FONT_PATH };
  const exported = await exportVideo(exportRequest, { tools, signal });
  if (exported.status === 'failed' && exported.code === 'interrupted') {
    return 'interrupted';
  }
  if (exported.status === 'failed') {
    io.stderr.write(`Export failed: ${printableSentence(exported.message)}\n`);
    return EXIT_FAILED;
  }

  try {
    await writeFileAtomically(reportPath, jsonText(reportJson(manifest, sha256Hex(manifestText), exported, voice.maybeDamaged)));
  } catch (error) {
    const code = fileErrorCode(error);
    if (code === null) throw error;
    io.stderr.write(`Cannot write output: ${reportPath} (${code})\n`);
    return EXIT_FAILED;
  }
  const encoder = exported.encoder;
  const megabytes = (exported.fileSizeBytes / 1_000_000).toFixed(1);
  const seconds = (exported.wallClockMs / 1000).toFixed(1);
  io.stdout.write(`Exported ${exported.videoPath}: ${size.width}x${size.height}, ${encoder.encoder} ${encoder.preset} crf ${encoder.crf}, ${megabytes} MB in ${seconds} s\n`);
  io.stdout.write(`Wrote ${reportPath}\n`);
  return EXIT_OK;
}

export async function runRenderCommand(argv: string[], io: CliIo, options: RenderOptions = {}): Promise<number> {
  const args = parseRenderArguments(argv);
  if (args === null) {
    io.stderr.write(`${RENDER_USAGE_LINE}\n`);
    return EXIT_USAGE;
  }
  const folder = args.folder;

  const tracing = await decideOutcomeTracing(options.tracking);
  // Read before the plan; recordResult looks again, in case a plan run replaced both meanwhile.
  const draft = await readDraftToRecord(folder, tracing);
  const deckRead = await readInput(join(folder, 'deck.json'), 'deck', 'a deck', parseDeck);
  if ('problem' in deckRead) {
    io.stderr.write(`${deckRead.problem}\n`);
    return EXIT_FAILED;
  }
  const planRead = await readInput(join(folder, 'plan.json'), 'plan', 'a video plan', parseVideoPlan);
  if ('problem' in planRead) {
    io.stderr.write(`${planRead.problem}\n`);
    return EXIT_FAILED;
  }
  const deck = deckRead.value;
  const plan = planRead.value;

  const voice: VoiceTrack = args.noVoice ? { status: 'absent' } : await loadVoiceTrack(folder, plan);
  if (voice.status === 'refused') {
    writeRefusal(io, voice.issues.map((issue) => issue.message));
    return EXIT_FAILED;
  }
  const clips = voice.status === 'ready' ? voice.clips : undefined;

  const pictures = await measurePictures(folder, deck, plan);
  if (pictures.outside.length > 0) {
    writeRefusal(io, pictures.outside.map((path) => `The picture ${printableLine(path, LONG_TEXT)} leads outside the job folder; refusing to read it.`));
    return EXIT_FAILED;
  }
  const metrics = await loadCaptionFontMetrics();
  const compiled = compileManifest({ deck, plan, pictureSizes: pictures.sizes, metrics, options: { burnedCaptions: args.burnedCaptions, watermarkText: args.watermarkText }, clips });
  if (compiled.status === 'refused') {
    writeRefusal(io, compiled.issues.map((issue) => issue.message));
    return EXIT_FAILED;
  }
  // Checked before anything is removed: the earlier video could not be made again from a picture
  // that has changed.
  const pictureProblem = await findPictureProblem(folder, compiled.manifest);
  if (pictureProblem !== null) {
    writeRefusal(io, [pictureProblem]);
    return EXIT_FAILED;
  }

  const voiceNotes: VoiceNotes = {
    sceneCount: clips?.size ?? null,
    captionNotes: [...(voice.status === 'ready' ? voice.timingNotes : []), ...compiled.captionNotes],
    maybeDamaged: voice.status === 'ready' ? voice.maybeDamaged : [],
  };

  // From here on files are written and FFmpeg runs, so a signal must not end this process at
  // once: it stops FFmpeg, the export removes its temporary files, and then the command ends.
  const stopping = new AbortController();
  const heardSignals: InterruptSignal[] = [];
  const stopListening = options.onInterrupt?.((signal) => {
    heardSignals.push(signal);
    stopping.abort();
  });
  let ending: number | 'interrupted';
  try {
    ending = await writeRender(compiled.manifest, voiceNotes, args, io, options.tools, stopping.signal);
  } finally {
    stopListening?.();
  }
  const firstSignal = heardSignals[0];
  // A signal that came after the video was finished changes nothing.
  if (ending !== 'interrupted') {
    // Whoever gave the signal wants the command to end, so nothing more is started.
    if (ending === EXIT_OK && firstSignal === undefined) {
      await recordResult(io, tracing, draft, plan, folder);
    }
    return ending;
  }
  if (firstSignal === undefined) {
    throw new Error('the export was interrupted without a signal');
  }
  io.stderr.write(`Interrupted by ${firstSignal}. No video was written.\n`);
  return interruptedExitCode(firstSignal);
}
