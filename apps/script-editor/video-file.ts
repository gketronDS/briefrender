// The finished video in a job folder: what `render` wrote there, whether it still is the video on
// the page, and sending it to the browser. Making it is in video-export.ts.
import { open, readFile, stat } from 'node:fs/promises';
import type { FileHandle } from 'node:fs/promises';
import type { ServerResponse } from 'node:http';
import { basename } from 'node:path';
import { pipeline } from 'node:stream/promises';
import { z } from 'zod';
import { readPlanFile } from '../cli/src/edit-files.ts';
import { manifestSha256, readJobManifest, RENDER_DEFAULTS } from '../cli/src/job-manifest.ts';
import type { JobManifestOptions } from '../cli/src/job-manifest.ts';
import { resolveJobFile } from '../media-executor/src/job-files.ts';
import { planFingerprint } from '../orchestrator/director/plan-fingerprint.ts';
import type { DownloadView, NextVideo, VideoFileView } from './script-types.ts';

const VIDEO_FILE = 'video.mp4';
const CAPTIONS_FILE = 'captions.srt';
const REPORT_FILE = 'render-report.json';

// By address. No path ever comes from a request, so a request cannot ask for another file.
const DOWNLOADS: ReadonlyMap<string, { file: string; extension: string; contentType: string }> = new Map([
  ['/download/video.mp4', { file: VIDEO_FILE, extension: '.mp4', contentType: 'video/mp4' }],
  ['/download/captions.srt', { file: CAPTIONS_FILE, extension: '.srt', contentType: 'application/x-subrip; charset=utf-8' }],
]);

// What the page needs of render-report.json; see reportJson in render-command.ts.
const ReportSchema = z.object({
  manifest_sha256: z.string(),
  height: z.number(),
  duration_seconds: z.number(),
  file_size_bytes: z.number(),
  burned_captions: z.boolean(),
  watermark: z.string().nullable(),
  cue_count: z.number(),
  // There only for a video with an audio track.
  audio: z.object({}).optional(),
});
type Report = z.infer<typeof ReportSchema>;

// Null when there is no finished video. `render` writes the report last, so a video without one, or
// of another size than it says, is not known to be whole.
async function readReport(folder: string): Promise<Report | null> {
  const report = await resolveJobFile(folder, REPORT_FILE);
  const video = await resolveJobFile(folder, VIDEO_FILE);
  if (typeof report === 'string' || typeof video === 'string') {
    return null;
  }
  try {
    const parsed = ReportSchema.parse(JSON.parse(await readFile(report.path, 'utf8')));
    const { size } = await stat(video.path);
    return size === parsed.file_size_bytes ? parsed : null;
  } catch {
    // Not a report of this program, or gone since: then there is nothing to offer.
    return null;
  }
}

interface VideoNow {
  next: NextVideo;
  // Of the manifest that `render` would write now; null when it would refuse.
  digest: string | null;
}

// What `render` would make now. Where only the audio stands in the way, that is the video without sound.
async function readVideoNow(folder: string, options: JobManifestOptions): Promise<VideoNow> {
  const read = await readJobManifest(folder, options);
  if (read.status === 'ready') {
    return { next: { state: 'ready', hasSound: read.voice.sceneCount !== null }, digest: manifestSha256(read.manifest) };
  }
  if (read.status === 'unreadable') {
    return { next: { state: 'refused', problems: [read.problem] }, digest: null };
  }
  if (read.status === 'refused') {
    return { next: { state: 'refused', problems: read.problems }, digest: null };
  }
  const silent = await readVideoNow(folder, { ...options, noVoice: true });
  return silent.digest === null ? silent : { next: { state: 'only_without_sound', problems: read.problems }, digest: silent.digest };
}

export async function readDownloadView(folder: string, prefix: string): Promise<DownloadView> {
  const plan = await readPlanFile(folder);
  const fingerprint = plan.ok ? planFingerprint(plan.value) : null;
  const now = await readVideoNow(folder, RENDER_DEFAULTS);
  const report = await readReport(folder);
  if (report === null) {
    return { fingerprint, file: null, next: now.next };
  }
  // `render` in a terminal may have been given options. They are part of the manifest, so the
  // digests can be compared only with the same ones.
  const { burned_captions: burnedCaptions, watermark: watermarkText } = report;
  const hasDefaults = burnedCaptions === RENDER_DEFAULTS.burnedCaptions && watermarkText === RENDER_DEFAULTS.watermarkText;
  const sameKind = hasDefaults ? now : await readVideoNow(folder, { burnedCaptions, watermarkText, noVoice: false });
  const file: VideoFileView = {
    url: `${prefix}/download/video.mp4`,
    captionsUrl: report.cue_count > 0 ? `${prefix}/download/captions.srt` : null,
    height: report.height,
    seconds: report.duration_seconds,
    bytes: report.file_size_bytes,
    hasCaptions: burnedCaptions && report.cue_count > 0,
    hasSound: report.audio !== undefined,
    isCurrent: report.manifest_sha256 === sameKind.digest,
  };
  return { fingerprint, file, next: now.next };
}

// The name of the video's folder, in both ways that HTTP has: the second holds any letter, and a
// browser that knows it prefers it.
export function attachmentHeader(folder: string, extension: string): string {
  // Characters that a file name cannot have on every system.
  const fileName = basename(folder).replace(/[\u0000-\u001f\u007f"*/:<>?\\|]/g, '-') + extension;
  const plainName = fileName.replace(/[^\x20-\x7e]/g, '_').replaceAll('%', '_');
  const anyName = encodeURIComponent(fileName).replace(/['()]/g, (letter) => `%${letter.charCodeAt(0).toString(16)}`);
  return `attachment; filename="${plainName}"; filename*=UTF-8''${anyName}`;
}

// False when this is not one of the two addresses, or there is no finished video.
export async function sendDownload(response: ServerResponse, folder: string, address: string): Promise<boolean> {
  const download = DOWNLOADS.get(address);
  if (download === undefined || (await readReport(folder)) === null) {
    return false;
  }
  // Looked up again each time: the file may have become a link that leads elsewhere.
  const resolved = await resolveJobFile(folder, download.file);
  if (typeof resolved === 'string') {
    return false;
  }
  let handle: FileHandle;
  try {
    handle = await open(resolved.path, 'r');
  } catch {
    return false;
  }
  try {
    const { size } = await handle.stat();
    response.writeHead(200, {
      'content-type': download.contentType,
      'content-length': size,
      'content-disposition': attachmentHeader(folder, download.extension),
    });
    // A person can cancel a download; that ends the pipeline with an error of no interest.
    await pipeline(handle.createReadStream({ autoClose: false }), response).catch(() => undefined);
    return true;
  } finally {
    await handle.close();
  }
}
