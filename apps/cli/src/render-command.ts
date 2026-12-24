// The `render` command (step 3a): deck.json + plan.json in a job folder -> manifest.json,
// captions.vtt, captions.srt, video.mp4 and render-report.json in the same folder.
// It reads the inputs, measures the pictures, compiles the manifest, writes it and the caption
// files, exports the video with one FFmpeg run, and records how the video was made.
// With a voice.json (from the voice command) the video also gets the narration's audio.
// It never changes deck.json, plan.json or voice.json, and it makes no network call.
import { createHash } from 'node:crypto';
import { readFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import { z } from 'zod';
import { parseDeck } from '../../../packages/contracts/src/deck.ts';
import type { Deck } from '../../../packages/contracts/src/deck.ts';
import type { RenderManifest } from '../../../packages/contracts/src/render-manifest.ts';
import { parseVideoPlan } from '../../../packages/contracts/src/video-plan.ts';
import type { VideoPlan } from '../../../packages/contracts/src/video-plan.ts';
import { compileManifest, scenePicturePaths } from '../../../packages/render/src/compile-manifest.ts';
import type { PictureSize } from '../../../packages/render/src/compile-manifest.ts';
import { DEFAULT_ENCODER_SETTINGS, OUTPUT_SIZES } from '../../../packages/render/src/ffmpeg/run-plan.ts';
import type { OutputSizeName } from '../../../packages/render/src/ffmpeg/run-plan.ts';
import { CAPTION_FONT_PATH, loadCaptionFontMetrics } from '../../../packages/render/src/font-metrics.ts';
import type { SceneClip } from '../../../packages/render/src/scene-timing.ts';
import { toSrt, toWebVtt } from '../../../packages/render/src/sidecars.ts';
import { exportVideo } from '../../media-executor/src/ffmpeg-export.ts';
import type { ExportResult } from '../../media-executor/src/ffmpeg-export.ts';
import type { FfmpegTools } from '../../media-executor/src/ffmpeg-tools.ts';
import { writeFileAtomically } from '../../media-executor/src/job-files.ts';
import { readPngSize } from '../../media-executor/src/slide-images.ts';
import { hasNarration } from '../../media-executor/src/voice/produce-voice.ts';
import { loadVoiceTrack } from '../../media-executor/src/voice/voice-file.ts';
import type { VoiceTrack } from '../../media-executor/src/voice/voice-file.ts';
import type { CliIo } from './cli.ts';

export const RENDER_USAGE_LINE = 'Usage: npm run cli -- render <folder> [--size 1080p|720p] [--no-burned-captions] [--watermark <text>] [--no-voice]';

const EXIT_OK = 0;
const EXIT_FAILED = 1;
const EXIT_USAGE = 2;

const VIDEO_FILE = 'video.mp4';
const MANIFEST_FILE = 'manifest.json';
const REPORT_FILE = 'render-report.json';

export interface RenderArguments {
  folder: string;
  size: OutputSizeName;
  burnedCaptions: boolean;
  watermarkText: string | null;
  // Set only when --no-voice was given.
  noVoice?: true;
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
  const args: RenderArguments = { folder, size, burnedCaptions: parsed.values['no-burned-captions'] !== true, watermarkText: watermark ?? null };
  if (parsed.values['no-voice'] === true) {
    args.noVoice = true;
  }
  return args;
}

function fileErrorCode(error: unknown): string | null {
  if (error instanceof Error && 'code' in error && typeof error.code === 'string') {
    return error.code;
  }
  return null;
}

// The first schema problem, as 'scenes.0.duration: <message>'.
function firstProblem(error: unknown): string {
  if (error instanceof z.ZodError) {
    const firstIssue = error.issues[0];
    const issuePath = firstIssue?.path.join('.') ?? '';
    return `${issuePath === '' ? '(top level)' : issuePath}: ${firstIssue?.message ?? 'invalid'}`;
  }
  if (error instanceof SyntaxError) {
    return 'not valid JSON';
  }
  return error instanceof Error ? error.message : 'unreadable';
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

// Each picture the plan's scenes show, measured from its PNG header. A picture that cannot be
// read or is not a PNG is left out; the compiler then reports it as picture_unreadable.
async function measurePictures(folder: string, deck: Deck, plan: VideoPlan): Promise<Map<string, PictureSize>> {
  const sizes = new Map<string, PictureSize>();
  for (const path of scenePicturePaths(deck, plan)) {
    try {
      const size = readPngSize(new Uint8Array(await readFile(join(folder, path))));
      if (size !== null) {
        sizes.set(path, size);
      }
    } catch {
      // Left out on purpose; see above.
    }
  }
  return sizes;
}

function jsonText(value: unknown): string {
  return JSON.stringify(value, null, 2) + '\n';
}

function sha256Hex(text: string): string {
  return createHash('sha256').update(text).digest('hex');
}

// The report's `audio` key, only for a video with an audio track.
function audioReportJson(manifest: RenderManifest) {
  const track = manifest.audio_track;
  if (track === undefined) {
    return {};
  }
  const clipCount = manifest.scenes.filter((scene) => scene.audio !== undefined).length;
  const { codec, sample_rate_hz, channels, bitrate_kbps } = track;
  return { audio: { codec, sample_rate_hz, channels, bitrate_kbps, clip_count: clipCount } };
}

// The build record (D19): which FFmpeg, which settings, and what came out. The encoder settings
// are the ones the export reports it used. Exported for its test.
export function reportJson(manifest: RenderManifest, manifestSha256: string, exported: Extract<ExportResult, { status: 'exported' }>) {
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
    ...audioReportJson(manifest),
  };
}

function manifestLines(manifest: RenderManifest, folder: string): string[] {
  const seconds = (manifest.total_frames / 30).toFixed(2);
  const cueCount = manifest.captions.cues.length;
  const captionMode = manifest.captions.burned_in ? 'burned in' : 'sidecar files only';
  return [
    `Manifest ${manifest.plan_id}: ${manifest.scenes.length} scenes, ${manifest.total_frames} frames (${seconds} s) at 30 fps`,
    `Captions: ${cueCount} cues, ${captionMode}`,
    `Wrote ${join(folder, MANIFEST_FILE)}, ${join(folder, 'captions.vtt')} and ${join(folder, 'captions.srt')}`,
  ];
}

// How many of the spoken scenes have audio. A scene left silent is said out loud here, since the
// video alone would not show whether that was meant.
function voiceLine(plan: VideoPlan, clips: ReadonlyMap<string, SceneClip>): string {
  const narrated = plan.scenes.filter(hasNarration);
  const spokenCount = narrated.filter((scene) => clips.has(scene.id)).length;
  const silentNote = spokenCount < narrated.length ? '; the others are silent for their planned length' : '';
  return `Voice: ${spokenCount} of ${narrated.length} scenes with narration have audio${silentNote}`;
}

function printRefusal(io: CliIo, issues: { message: string }[]): void {
  io.stderr.write(`Cannot render: ${issues.length} problem(s) found. Nothing was written.\n`);
  for (const issue of issues) {
    io.stderr.write(`  ${issue.message}\n`);
  }
}

export async function runRenderCommand(argv: string[], io: CliIo, options: { tools?: Partial<FfmpegTools> } = {}): Promise<number> {
  const args = parseRenderArguments(argv);
  if (args === null) {
    io.stderr.write(`${RENDER_USAGE_LINE}\n`);
    return EXIT_USAGE;
  }
  const folder = args.folder;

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

  const voice: VoiceTrack = args.noVoice === true ? { status: 'absent' } : await loadVoiceTrack(folder, plan);
  if (voice.status === 'refused') {
    printRefusal(io, voice.issues);
    return EXIT_FAILED;
  }
  const clips = voice.status === 'ready' ? voice.clips : undefined;

  const pictureSizes = await measurePictures(folder, deck, plan);
  const metrics = await loadCaptionFontMetrics();
  const compiled = compileManifest({ deck, plan, pictureSizes, metrics, options: { burnedCaptions: args.burnedCaptions, watermarkText: args.watermarkText }, clips });
  if (compiled.status === 'refused') {
    printRefusal(io, compiled.issues);
    return EXIT_FAILED;
  }
  const manifest = compiled.manifest;

  // The manifest and the caption files are correct without a video, so they are written first
  // and stay when the export fails. A video and report from an earlier render would not match
  // them, so both are removed before the export starts: after a failed export neither is left.
  // (A refused plan returned above, before anything was written or removed.)
  const manifestText = jsonText(manifest);
  const reportPath = join(folder, REPORT_FILE);
  try {
    await writeFileAtomically(join(folder, MANIFEST_FILE), manifestText);
    await writeFileAtomically(join(folder, 'captions.vtt'), toWebVtt(manifest));
    await writeFileAtomically(join(folder, 'captions.srt'), toSrt(manifest));
    await rm(join(folder, VIDEO_FILE), { force: true });
    await rm(reportPath, { force: true });
  } catch (error) {
    const code = fileErrorCode(error);
    if (code === null) throw error;
    io.stderr.write(`Cannot write output: ${folder} (${code})\n`);
    return EXIT_FAILED;
  }
  for (const line of manifestLines(manifest, folder)) {
    io.stdout.write(`${line}\n`);
  }
  if (clips !== undefined) {
    io.stdout.write(`${voiceLine(plan, clips)}\n`);
  }

  const size = OUTPUT_SIZES[args.size];
  const exportRequest = { jobFolder: folder, manifest, size, encoder: DEFAULT_ENCODER_SETTINGS, outputFileName: VIDEO_FILE, fontPath: CAPTION_FONT_PATH };
  const exported = await exportVideo(exportRequest, { tools: options.tools });
  if (exported.status === 'failed') {
    io.stderr.write(`Export failed: ${exported.message}\n`);
    return EXIT_FAILED;
  }

  try {
    await writeFileAtomically(reportPath, jsonText(reportJson(manifest, sha256Hex(manifestText), exported)));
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
