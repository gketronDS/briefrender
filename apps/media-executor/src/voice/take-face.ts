// Which face a scene shows, and where all faces go: the changes of presenter.json. A face is bound
// to the sound of its own take (audio_sha256), so when a program is stopped between voice.json and
// this file, a scene can lack its face but never show it with other sound.
// The caller holds the folder's voice lock, and has changed the sound already. So a file that cannot
// be read or written is said in words here and not thrown: the change of the sound counts.
import { rm } from 'node:fs/promises';
import { join } from 'node:path';
import { RENDER_FPS } from '../../../../packages/contracts/src/render-manifest.ts';
import type { VideoPlan } from '../../../../packages/contracts/src/video-plan.ts';
import type { PresenterCorner, PresenterSize } from '../../../../packages/render/src/presenter-layout.ts';
import { writeFileAtomically } from '../job-files.ts';
import { cameraFileName, errorCode, PRESENTER_FILE, PRESENTER_FILE_FORMAT, readPresenterFile, resolveCameraFile, unreadable } from './presenter-file.ts';
import type { PresenterEntry, PresenterFile } from './presenter-file.ts';
import { readTakes } from './takes.ts';
import type { Take } from './takes.ts';
import { fileSha256 } from './voice-file.ts';

export interface FaceWork {
  realJobFolder: string;
  plan: VideoPlan;
}

export interface PresenterLook {
  corner: PresenterCorner;
  size: PresenterSize;
}

export const DEFAULT_LOOK: PresenterLook = { corner: 'bottom_right', size: 'medium' };

// Null when it was done. `notWritten`: the file itself is good, but could not be written.
type FaceProblem = { problem: string; notWritten: boolean } | null;

// Changes presenter.json. One that cannot be used is left as it is: it may be a person's own work.
async function changePresenterFile(work: FaceWork, change: (file: PresenterFile) => PresenterFile): Promise<FaceProblem> {
  const read = await readPresenterFile(work.realJobFolder);
  if (read !== null && 'problem' in read) {
    return { problem: read.problem, notWritten: false };
  }
  const before: PresenterFile = read?.file ?? { format: PRESENTER_FILE_FORMAT, ...DEFAULT_LOOK, scenes: [] };
  const { corner, size, scenes } = change(before);
  // In the order of the plan, and without scenes that it no longer has: the video leaves those out anyway.
  const inPlan = work.plan.scenes.flatMap((scene) => scenes.find((entry) => entry.scene_id === scene.id) ?? []);
  const path = join(work.realJobFolder, PRESENTER_FILE);
  const saysNothing = inPlan.length === 0 && corner === DEFAULT_LOOK.corner && size === DEFAULT_LOOK.size;
  const file: PresenterFile = { format: PRESENTER_FILE_FORMAT, corner, size, scenes: inPlan };
  try {
    await (saysNothing ? rm(path, { force: true }) : writeFileAtomically(path, JSON.stringify(file, null, 2) + '\n'));
    return null;
  } catch (error) {
    const code = errorCode(error);
    if (code === null) throw error;
    return { problem: `${PRESENTER_FILE} could not be changed (${code}).`, notWritten: true };
  }
}

// Gives the scene this entry, or none.
async function replaceFace(work: FaceWork, sceneId: string, entry: PresenterEntry | null): Promise<FaceProblem> {
  return changePresenterFile(work, (file) => {
    const others = file.scenes.filter((one) => one.scene_id !== sceneId);
    return { ...file, scenes: entry === null ? others : [...others, entry] };
  });
}

type TakeVideo = NonNullable<Take['video']>;

// Why the take's picture cannot be shown, or null when it can.
async function findPictureProblem(realJobFolder: string, video: TakeVideo): Promise<string | null> {
  const resolved = await resolveCameraFile(realJobFolder, video.file);
  if ('problem' in resolved) {
    return resolved.problem;
  }
  const name = cameraFileName(video.file);
  try {
    const isUnchanged = (await fileSha256(resolved.path)) === video.sha256;
    return isUnchanged ? null : `${name} is no longer the one that was saved`;
  } catch (error) {
    return unreadable(name, error);
  }
}

function entryOf(take: Take, video: TakeVideo): PresenterEntry {
  return {
    scene_id: take.scene_id,
    file: video.file,
    sha256: video.sha256,
    duration_ms: Math.round((video.picture_count * 1000) / RENDER_FPS),
    width_px: video.width_px,
    height_px: video.height_px,
    audio_sha256: take.sha256,
  };
}

// For a take whose sound the scene uses already. The sound counts without the face too, so what
// keeps the face away is a note and no refusal.
export async function showFaceOfTake(work: FaceWork, sceneId: string, takeNumber: number, showFace: boolean): Promise<{ notes: string[] }> {
  const read = await readTakes(work.realJobFolder);
  const take = 'takes' in read ? read.takes.find((one) => one.scene_id === sceneId && one.number === takeNumber) : undefined;
  if (!showFace || take?.video === undefined) {
    return removeFace(work, sceneId);
  }
  const pictureProblem = await findPictureProblem(work.realJobFolder, take.video);
  const entry = pictureProblem === null ? entryOf(take, take.video) : null;
  const fileProblem = await replaceFace(work, sceneId, entry);
  const reason = pictureProblem ?? fileProblem?.problem.replace(/\.$/, '');
  return { notes: reason === undefined ? [] : [`The sound of take ${takeNumber} is used, but the face is not shown: ${reason}.`] };
}

// With a presenter.json that cannot be used nothing is done; the page shows that problem anyway.
export async function removeFace(work: FaceWork, sceneId: string): Promise<{ notes: string[] }> {
  const failed = await replaceFace(work, sceneId, null);
  const isStillThere = failed !== null && failed.notWritten;
  return { notes: isStillThere ? [`${failed.problem.replace(/\.$/, '')}, so the face chosen before is still in it.`] : [] };
}

// Where the faces of the whole video go, and how large they are.
export async function setPresenterLook(work: FaceWork, look: PresenterLook): Promise<{ problem: string } | null> {
  const failed = await changePresenterFile(work, (file) => ({ ...file, ...look }));
  return failed === null ? null : { problem: `${failed.problem} Nothing was changed.` };
}
