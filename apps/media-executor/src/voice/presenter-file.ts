// presenter.json: which camera file shows the speaker of each scene, and where the face goes.
// Anyone may have edited it since it was written, so everything in it is checked again before
// it is used, as for voice.json.
import { lstat, readFile, realpath, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { z } from 'zod';
import { LONG_TEXT, quoted } from '../../../../packages/contracts/src/printable-text.ts';
import { MAX_PRESENTER_MS, ScenePresenterSchema } from '../../../../packages/contracts/src/render-manifest.ts';
import type { VideoPlan } from '../../../../packages/contracts/src/video-plan.ts';
import { isSafeRelativePath } from '../../../../packages/contracts/src/safe-path.ts';
import { PRESENTER_CORNERS, PRESENTER_SIZES } from '../../../../packages/render/src/presenter-layout.ts';
import type { PresenterChoice, PresenterFace } from '../../../../packages/render/src/presenter-layout.ts';
import { MAX_SCENES } from '../../../../packages/render/src/render-issues.ts';
import { resolveJobFile } from '../job-files.ts';
import { fileSha256 } from './voice-file.ts';

export const PRESENTER_FILE = 'presenter.json';
export const PRESENTER_FILE_FORMAT = 'briefrender-presenter/1';

// 60 entries take about 25 KB.
const MAX_PRESENTER_FILE_BYTES = 1_000_000;
// 120 seconds at 6 Mb/s, more than a camera picture of this size needs, is 90 MB.
export const MAX_CAMERA_FILE_BYTES = 100_000_000;

const hexSha256 = z.string().regex(/^[0-9a-f]{64}$/);

const PresenterEntrySchema = z.object({
  scene_id: z.string(),
  // Relative to the job folder, with '/' separators.
  file: z.string(),
  sha256: hexSha256,
  duration_ms: z.number().int().min(1).max(MAX_PRESENTER_MS),
  width_px: ScenePresenterSchema.shape.width_px,
  height_px: ScenePresenterSchema.shape.height_px,
  // Of the sound of the same take.
  audio_sha256: hexSha256,
});

const PresenterFileSchema = z.object({
  format: z.literal(PRESENTER_FILE_FORMAT),
  corner: z.enum(PRESENTER_CORNERS),
  size: z.enum(PRESENTER_SIZES),
  scenes: z.array(PresenterEntrySchema).max(MAX_SCENES),
});

export type PresenterEntry = z.output<typeof PresenterEntrySchema>;
export type PresenterFile = z.output<typeof PresenterFileSchema>;

export type PresenterTrack =
  | { status: 'absent' }
  // `goneSceneProblems`: why `render` refuses the faces that were left out. Never filled without `leaveOutGoneScenes`.
  | { status: 'ready'; choice: PresenterChoice; goneSceneProblems: string[] }
  // One plain sentence for each problem.
  | { status: 'refused'; problems: string[] };

// What a person can do about any of these but a scene that is gone.
const ADVICE = 'choose the camera take again, or delete presenter.json to show no faces.';

function fileProblem(reason: string): string {
  return `presenter.json cannot be used (${reason}); ${ADVICE}`;
}

export function sceneProblem(sceneId: string, sentence: string): string {
  return `Scene ${quoted(sceneId, LONG_TEXT)}: ${sentence}; ${ADVICE}`;
}

// The editor no longer shows the takes of such a scene, so none can be chosen again.
export function goneSceneProblem(sceneId: string): string {
  const reason = 'presenter.json has a camera video for it, but plan.json has no such scene';
  return `Scene ${quoted(sceneId, LONG_TEXT)}: ${reason}; remove its entry from presenter.json, or delete presenter.json to show no faces.`;
}

export function errorCode(error: unknown): string | null {
  return error instanceof Error && 'code' in error && typeof error.code === 'string' ? error.code : null;
}

async function somethingIsAt(path: string): Promise<boolean> {
  try {
    await lstat(path);
    return true;
  } catch (error) {
    return errorCode(error) !== 'ENOENT';
  }
}

// The text of presenter.json, or null when there is none.
async function readPresenterText(realJobFolder: string): Promise<{ text: string | null } | { problem: string }> {
  const resolved = await resolveJobFile(realJobFolder, PRESENTER_FILE);
  if (resolved === 'outside') {
    return { problem: fileProblem('it is a link that leads outside the job folder') };
  }
  if (resolved === 'missing') {
    // Also the answer for a folder, or a link to nothing: something is there, but no file.
    const isThere = await somethingIsAt(join(realJobFolder, PRESENTER_FILE));
    return isThere ? { problem: fileProblem('it is not a file that can be read') } : { text: null };
  }
  try {
    if ((await stat(resolved.path)).size > MAX_PRESENTER_FILE_BYTES) {
      return { problem: fileProblem('it is larger than 1 MB') };
    }
    return { text: await readFile(resolved.path, 'utf8') };
  } catch (error) {
    const code = errorCode(error);
    if (code === null) throw error;
    return { problem: fileProblem(code) };
  }
}

function parsePresenterText(text: string): { file: PresenterFile } | { problem: string } {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return { problem: fileProblem('not valid JSON') };
  }
  const parsed = PresenterFileSchema.safeParse(raw);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    const where = issue?.path.join('.') ?? '';
    return { problem: fileProblem(`${where === '' ? '(top level)' : where}: ${issue?.message ?? 'invalid'}`) };
  }
  const sceneIds = new Set(parsed.data.scenes.map((entry) => entry.scene_id));
  if (sceneIds.size !== parsed.data.scenes.length) {
    return { problem: fileProblem('a scene is listed twice') };
  }
  return { file: parsed.data };
}

// Null when there is no presenter.json.
export async function readPresenterFile(jobFolder: string): Promise<{ file: PresenterFile } | { problem: string } | null> {
  const read = await readPresenterText(await realpath(jobFolder));
  if ('problem' in read) {
    return read;
  }
  return read.text === null ? null : parsePresenterText(read.text);
}

// As the sentences about a camera file begin.
export function cameraFileName(file: string): string {
  return `its camera video ${quoted(file, LONG_TEXT)}`;
}

// The real path of a camera file, or the sentence that says why it cannot be read. It is then known
// to be inside the job folder and of a usable size, but not yet to hold the right picture.
export async function resolveCameraFile(realJobFolder: string, file: string): Promise<{ path: string } | { problem: string }> {
  const name = cameraFileName(file);
  if (!isSafeRelativePath(file)) {
    return { problem: `${name} is not a path inside the job folder, so it was not read` };
  }
  if (!file.endsWith('.mp4')) {
    return { problem: `${name} is not an .mp4 file` };
  }
  const resolved = await resolveJobFile(realJobFolder, file);
  if (resolved === 'missing') {
    return { problem: `${name} is missing` };
  }
  if (resolved === 'outside') {
    return { problem: `${name} leads outside the job folder, so it was not read` };
  }
  try {
    const isTooLarge = (await stat(resolved.path)).size > MAX_CAMERA_FILE_BYTES;
    return isTooLarge ? { problem: `${name} is larger than ${MAX_CAMERA_FILE_BYTES / 1_000_000} MB` } : resolved;
  } catch (error) {
    return { problem: unreadable(name, error) };
  }
}

export function unreadable(name: string, error: unknown): string {
  const code = errorCode(error);
  if (code === null) throw error;
  return `${name} cannot be read (${code})`;
}

// The sentence that says why an entry's camera file cannot be used, or null when it can.
async function findCameraFileProblem(entry: PresenterEntry, realJobFolder: string): Promise<string | null> {
  const resolved = await resolveCameraFile(realJobFolder, entry.file);
  if ('problem' in resolved) {
    return resolved.problem;
  }
  const name = cameraFileName(entry.file);
  try {
    const isSameFile = (await fileSha256(resolved.path)) === entry.sha256;
    return isSameFile ? null : `${name} is not the one presenter.json records`;
  } catch (error) {
    return unreadable(name, error);
  }
}

function faceOf(entry: PresenterEntry): PresenterFace {
  return {
    path: entry.file,
    sha256: entry.sha256,
    durationMs: entry.duration_ms,
    widthPx: entry.width_px,
    heightPx: entry.height_px,
    audioSha256: entry.audio_sha256,
  };
}

// Every face by scene id, or every reason one cannot be used. Whether a face is shown depends on
// the scene's audio, which the compiler compares. With `skipFiles` the camera files are not looked
// at, for a video that shows no face; presenter.json itself is still checked. With `leaveOutGoneScenes`
// a face for a scene that the plan no longer has does not stand in the way of the others.
export async function loadPresenterTrack(
  jobFolder: string,
  plan: VideoPlan,
  { skipFiles = false, leaveOutGoneScenes = false } = {},
): Promise<PresenterTrack> {
  const read = await readPresenterFile(jobFolder);
  if (read === null) {
    return { status: 'absent' };
  }
  if ('problem' in read) {
    return { status: 'refused', problems: [read.problem] };
  }
  const realJobFolder = await realpath(jobFolder);
  const planSceneIds = new Set(plan.scenes.map((scene) => scene.id));
  const faces = new Map<string, PresenterFace>();
  const problems: string[] = [];
  const goneSceneProblems: string[] = [];
  for (const entry of read.file.scenes) {
    if (!planSceneIds.has(entry.scene_id)) {
      const listForIt = leaveOutGoneScenes ? goneSceneProblems : problems;
      listForIt.push(goneSceneProblem(entry.scene_id));
      continue;
    }
    const problem = skipFiles ? null : await findCameraFileProblem(entry, realJobFolder);
    if (problem === null) {
      faces.set(entry.scene_id, faceOf(entry));
    } else {
      problems.push(sceneProblem(entry.scene_id, problem));
    }
  }
  if (problems.length > 0) {
    return { status: 'refused', problems };
  }
  return { status: 'ready', choice: { corner: read.file.corner, size: read.file.size, faces }, goneSceneProblems };
}
