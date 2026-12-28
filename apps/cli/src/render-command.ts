// The `render` command (step 3a): deck.json + plan.json in a job folder -> manifest.json,
// captions.vtt, captions.srt, video.mp4 and render-report.json in the same folder.
// It reads the inputs, measures the pictures, compiles the manifest, writes it and the caption
// files, exports the video with one FFmpeg run, and records how the video was made.
// With a voice.json (from the voice command) the video also gets the narration's audio, and with
// a presenter.json the faces recorded with that audio.
// It never changes deck.json, plan.json, voice.json or presenter.json. When the plan run was
// recorded, counts of what was changed since the draft are added to its trace (see
// outcome-recording.ts); that is the only network call.
import { randomBytes } from 'node:crypto';
import { readdir, rename, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import { printableLine, printableSentence } from '../../../packages/contracts/src/printable-text.ts';
import type { RenderManifest } from '../../../packages/contracts/src/render-manifest.ts';
import { DEFAULT_ENCODER_SETTINGS, OUTPUT_SIZES } from '../../../packages/render/src/ffmpeg/run-plan.ts';
import type { OutputSizeName } from '../../../packages/render/src/ffmpeg/run-plan.ts';
import { CAPTION_FONT_PATH } from '../../../packages/render/src/font-metrics.ts';
import { goneSceneFaceLeftOut, presenterLeftOut } from '../../../packages/render/src/render-issues.ts';
import { toSrt, toWebVtt } from '../../../packages/render/src/sidecars.ts';
import { exportVideo, findPresenterProblem } from '../../media-executor/src/ffmpeg-export.ts';
import type { ExportRequest, ExportResult } from '../../media-executor/src/ffmpeg-export.ts';
import type { FfmpegTools } from '../../media-executor/src/ffmpeg-tools.ts';
import { exportVideoInContainer, findContainerExportProblem } from '../../media-executor/src/isolation/export-in-container.ts';
import type { Isolation } from '../../media-executor/src/isolation/read-untrusted-file.ts';
import { writeFileAtomically } from '../../media-executor/src/job-files.ts';
import type { VoiceEntry } from '../../media-executor/src/voice/voice-file.ts';
import { damageWarning } from '../../media-executor/src/voice/voice-issues.ts';
import type { CliIo } from './cli.ts';
import { manifestSha256, manifestText, readJobManifest } from './job-manifest.ts';
import type { JobManifest } from './job-manifest.ts';
import { decideOutcomeTracing, readDraftToRecord, recordResult } from './outcome-recording.ts';
import type { OutcomeTracking } from './outcome-recording.ts';
import { interruptedExitCode } from './plan-command.ts';
import type { InterruptSignal, PlanEnvironment } from './plan-command.ts';

export const RENDER_USAGE_LINE = 'Usage: npm run cli -- render <folder> [--size 1080p|720p] [--no-burned-captions] [--watermark <text>] [--no-voice] [--isolated]';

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
  // Run FFmpeg only inside a container; see docs/untrusted-files.md.
  isolated: boolean;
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
        isolated: { type: 'boolean' },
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
    isolated: parsed.values.isolated === true,
  };
}

function fileErrorCode(error: unknown): string | null {
  if (error instanceof Error && 'code' in error && typeof error.code === 'string') {
    return error.code;
  }
  return null;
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

function scenesWithFace(manifest: RenderManifest): string[] {
  return manifest.scenes.filter((scene) => scene.presenter !== undefined).map((scene) => scene.id);
}

// The report's `presenter` key, only for a job with camera files.
function presenterReportJson(manifest: RenderManifest, facelessSceneIds: string[]) {
  const shownSceneIds = scenesWithFace(manifest);
  if (shownSceneIds.length === 0 && facelessSceneIds.length === 0) {
    return {};
  }
  return { presenter: { shown_scenes: shownSceneIds, left_out_scenes: facelessSceneIds } };
}

// The build record (D19): which FFmpeg, which settings, and what came out. The encoder settings
// are the ones the export reports it used. Exported for its test.
export function reportJson(
  manifest: RenderManifest,
  manifestDigest: string,
  exported: Extract<ExportResult, { status: 'exported' }>,
  maybeDamaged: VoiceEntry[] = [],
  facelessSceneIds: string[] = [],
) {
  const encoder = exported.encoder;
  return {
    format: 'briefrender-render-report/1',
    video: VIDEO_FILE,
    manifest: MANIFEST_FILE,
    manifest_sha256: manifestDigest,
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
    ...presenterReportJson(manifest, facelessSceneIds),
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
  // Which container is used with --isolated.
  isolation?: Isolation;
  // Registers a listener for the signals that end a program, as for the plan command. Without it
  // a signal ends this process at once, and FFmpeg goes on alone.
  onInterrupt?: PlanEnvironment['onInterrupt'];
  // Without it nothing is recorded.
  tracking?: OutcomeTracking;
}

// Writes the manifest and the caption files, exports the video and writes the report. Gives the
// exit code, or 'interrupted' when a signal stopped the export; the caller then says so.
async function writeRender(
  job: Extract<JobManifest, { status: 'ready' }>,
  args: RenderArguments,
  io: CliIo,
  options: RenderOptions,
  signal: AbortSignal,
): Promise<number | 'interrupted'> {
  const exportRequest: ExportRequest = {
    jobFolder: args.folder,
    manifest: job.manifest,
    size: OUTPUT_SIZES[args.size],
    encoder: DEFAULT_ENCODER_SETTINGS,
    outputFileName: VIDEO_FILE,
    fontPath: CAPTION_FONT_PATH,
  };
  const containerOptions = { ...options.isolation, signal };
  if (args.isolated) {
    // Asked before anything is removed, as findPresenterProblem is for a direct render.
    const problem = await findContainerExportProblem(exportRequest, containerOptions);
    if (signal.aborted) {
      return 'interrupted';
    }
    if (problem !== null) {
      writeRefusal(io, [printableSentence(problem)]);
      return EXIT_FAILED;
    }
  }
  const { manifest, voice, facelessSceneIds, goneFaceSceneIds } = job;
  const folder = args.folder;
  // The manifest and the caption files are correct without a video, so they are written first
  // and stay when the export fails. A video and report from an earlier render would not match
  // them, so both are removed first: after a failed export neither is left.
  // (A refused plan returned above, before anything was written or removed.)
  const reportPath = join(folder, REPORT_FILE);
  try {
    await removeLeftoverTemporaryFiles(folder);
    await replaceEarlierRender(folder, [
      { name: MANIFEST_FILE, content: manifestText(manifest) },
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
    io.stdout.write(`Voice: ${voice.sceneCount} ${voice.sceneCount === 1 ? 'scene has' : 'scenes have'} audio\n`);
  }
  const faceCount = scenesWithFace(manifest).length;
  if (faceCount > 0) {
    io.stdout.write(`Presenter: ${faceCount} ${faceCount === 1 ? 'scene shows' : 'scenes show'} the speaker's face\n`);
  }
  for (const sceneId of facelessSceneIds) {
    io.stderr.write(`${presenterLeftOut(sceneId)}\n`);
  }
  for (const sceneId of goneFaceSceneIds) {
    io.stderr.write(`${goneSceneFaceLeftOut(sceneId)}\n`);
  }
  for (const note of voice.captionNotes) {
    io.stderr.write(`${note}\n`);
  }
  for (const entry of voice.maybeDamaged) {
    io.stderr.write(`${damageWarning(entry.scene_id, entry.file)}\n`);
  }

  const exported = args.isolated ? await exportVideoInContainer(exportRequest, containerOptions) : await exportVideo(exportRequest, { tools: options.tools, signal });
  if (exported.status === 'failed' && exported.code === 'interrupted') {
    return 'interrupted';
  }
  if (exported.status === 'failed') {
    io.stderr.write(`Export failed: ${printableSentence(exported.message)}\n`);
    return EXIT_FAILED;
  }

  try {
    await writeFileAtomically(reportPath, jsonText(reportJson(manifest, manifestSha256(manifest), exported, voice.maybeDamaged, facelessSceneIds)));
  } catch (error) {
    const code = fileErrorCode(error);
    if (code === null) throw error;
    io.stderr.write(`Cannot write output: ${reportPath} (${code})\n`);
    return EXIT_FAILED;
  }
  const encoder = exported.encoder;
  const megabytes = (exported.fileSizeBytes / 1_000_000).toFixed(1);
  const seconds = (exported.wallClockMs / 1000).toFixed(1);
  io.stdout.write(`Exported ${exported.videoPath}: ${exportRequest.size.width}x${exportRequest.size.height}, ${encoder.encoder} ${encoder.preset} crf ${encoder.crf}, ${megabytes} MB in ${seconds} s\n`);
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
  const read = await readJobManifest(folder, args);
  if (read.status === 'unreadable') {
    io.stderr.write(`${read.problem}\n`);
    return EXIT_FAILED;
  }
  if (read.status !== 'ready') {
    writeRefusal(io, read.problems);
    return EXIT_FAILED;
  }
  // Asked before anything is removed: with a camera file that cannot be used, the earlier video
  // could not be made again. The export asks again, because a file can change between the two.
  // With --isolated ffprobe must not open them here, and writeRender asks in the container.
  const presenterProblem = args.isolated ? null : await findPresenterProblem(folder, read.manifest, options.tools);
  if (presenterProblem !== null) {
    writeRefusal(io, [presenterProblem]);
    return EXIT_FAILED;
  }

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
    ending = await writeRender(read, args, io, options, stopping.signal);
  } finally {
    stopListening?.();
  }
  const firstSignal = heardSignals[0];
  // A signal that came after the video was finished changes nothing.
  if (ending !== 'interrupted') {
    // Whoever gave the signal wants the command to end, so nothing more is started.
    if (ending === EXIT_OK && firstSignal === undefined) {
      await recordResult(io, tracing, draft, read.plan, folder);
    }
    return ending;
  }
  if (firstSignal === undefined) {
    throw new Error('the export was interrupted without a signal');
  }
  io.stderr.write(`Interrupted by ${firstSignal}. No video was written.\n`);
  return interruptedExitCode(firstSignal);
}
