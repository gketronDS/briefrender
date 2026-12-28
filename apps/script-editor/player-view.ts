// What the page's player gets: the very manifest that `render` would write now, without any option,
// and the address of every file that the video is made of. Where `render` refuses the voice, the
// player still shows the video, with the sound of the scenes whose audio fits. So it does where
// `render` refuses a face that is left over from a scene that is gone. It writes nothing.
import type { RenderManifest } from '../../packages/contracts/src/render-manifest.ts';
import { inputPictures } from '../../packages/render/src/ffmpeg/lower.ts';
import { presenterLeftOut } from '../../packages/render/src/render-issues.ts';
import { manifestSha256, readJobManifest, RENDER_DEFAULTS } from '../cli/src/job-manifest.ts';
import type { JobFileList } from './job-file-list.ts';
import { fontAddress } from './page-files.ts';
import { sentencesForPage } from './page-sentences.ts';
import type { FileAddress, PlayerVideo } from './script-types.ts';

export type PlayerResult = { video: PlayerVideo } | { problems: string[] };

function addressFor(file: string, url: string | null): FileAddress {
  if (url === null) {
    // The checks of voice.json and presenter.json refuse such a file before a manifest exists, so this is a bug.
    throw new Error(`no address for the file ${JSON.stringify(file)}`);
  }
  return { file, url };
}

function clipAddresses(manifest: RenderManifest, files: JobFileList): FileAddress[] {
  const clips = manifest.scenes.flatMap((scene) => (scene.audio === undefined ? [] : [scene.audio]));
  return clips.map((clip) => addressFor(clip.path, files.addClip(clip.path, clip.sha256)));
}

function cameraAddresses(manifest: RenderManifest, files: JobFileList): FileAddress[] {
  const faces = manifest.scenes.flatMap((scene) => (scene.presenter === undefined ? [] : [scene.presenter]));
  return faces.map((face) => addressFor(face.path, files.addCameraVideo(face.path, face.sha256)));
}

function goneFaceNote(problem: string): string {
  return `${problem} Until then the render command refuses to make the video.`;
}

export async function readPlayerVideo(folder: string, files: JobFileList): Promise<PlayerResult> {
  const read = await readJobManifest(folder, { ...RENDER_DEFAULTS, useVoiceThatFits: true, leaveOutGoneFaces: true });
  if (read.status === 'unreadable') {
    return { problems: [read.problem] };
  }
  if (read.status !== 'ready') {
    return { problems: read.problems };
  }
  const { manifest, voice, facelessSceneIds, goneFaceProblems } = read;
  const forPage = sentencesForPage(manifest.scenes.map((scene) => scene.id));
  const fontFiles = [manifest.font.file_name, ...(manifest.drawing_fonts ?? []).map((font) => font.file_name)];
  const video: PlayerVideo = {
    manifest,
    digest: manifestSha256(manifest),
    pictures: inputPictures(manifest).map((picture) => ({ file: picture.path, url: files.addPicture(picture.path, picture.sha256) })),
    clips: clipAddresses(manifest, files),
    presenters: cameraAddresses(manifest, files),
    fonts: fontFiles.map((file) => ({ file, url: fontAddress(file) })),
    captionNotes: voice.captionNotes.map(forPage),
    facelessNotes: [...facelessSceneIds.map(presenterLeftOut), ...goneFaceProblems.map(goneFaceNote)].map(forPage),
    voiceProblems: voice.problems.map(forPage),
  };
  return { video };
}
