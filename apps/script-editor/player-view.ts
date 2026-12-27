// What the page's player gets: the very manifest that `render` would write now, without any option,
// and the address of every file that the video is made of. It writes nothing.
import type { RenderManifest } from '../../packages/contracts/src/render-manifest.ts';
import { inputPictures } from '../../packages/render/src/ffmpeg/lower.ts';
import { manifestSha256, readJobManifest, RENDER_DEFAULTS } from '../cli/src/job-manifest.ts';
import type { JobFileList } from './job-file-list.ts';
import { fontAddress } from './page-files.ts';
import { sentencesForPage } from './page-sentences.ts';
import type { FileAddress, PlayerVideo } from './script-types.ts';

export type PlayerResult = { video: PlayerVideo } | { problems: string[] };

function clipAddresses(manifest: RenderManifest, files: JobFileList): FileAddress[] {
  const clips = manifest.scenes.flatMap((scene) => (scene.audio === undefined ? [] : [scene.audio]));
  return clips.map((clip) => {
    const url = files.addClip(clip.path, clip.sha256);
    if (url === null) {
      // The voice check refuses such a file before a manifest exists, so this is a bug.
      throw new Error(`no address for the clip ${JSON.stringify(clip.path)}`);
    }
    return { file: clip.path, url };
  });
}

export async function readPlayerVideo(folder: string, files: JobFileList): Promise<PlayerResult> {
  let read = await readJobManifest(folder, RENDER_DEFAULTS);
  // `render` refuses a voice that does not fit the words. The page still has a video to show: the
  // one that `render --no-voice` makes, and it says why there is no sound.
  let silentBecause: string[] | null = null;
  if (read.status === 'voice_refused') {
    silentBecause = read.problems;
    read = await readJobManifest(folder, { ...RENDER_DEFAULTS, noVoice: true });
  }
  if (read.status === 'unreadable') {
    return { problems: [read.problem] };
  }
  if (read.status !== 'ready') {
    return { problems: read.problems };
  }
  const { manifest, voice } = read;
  const forPage = sentencesForPage(manifest.scenes.map((scene) => scene.id));
  const fontFiles = [manifest.font.file_name, ...(manifest.drawing_fonts ?? []).map((font) => font.file_name)];
  const video: PlayerVideo = {
    manifest,
    digest: manifestSha256(manifest),
    pictures: inputPictures(manifest).map((picture) => ({ file: picture.path, url: files.addPicture(picture.path, picture.sha256) })),
    clips: clipAddresses(manifest, files),
    fonts: fontFiles.map((file) => ({ file, url: fontAddress(file) })),
    captionNotes: voice.captionNotes.map(forPage),
    silentBecause: silentBecause?.map(forPage) ?? null,
  };
  return { video };
}
