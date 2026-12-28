// Loads what one scene of the video needs: its slide, drawn and ready, and its sound. A picture or
// a font that cannot be loaded fails the scene, because the frame would be wrong without it. A clip
// that cannot be played does not: the scene is then silent and says so. Nor does a camera video: the
// scene is then shown without the face.
import type { ManifestScene, RenderManifest } from '../../../../packages/contracts/src/render-manifest.ts';
import { presenterPictureCount } from '../../../../packages/render/src/frame-at.ts';
import { FPS } from '../../../../packages/render/src/frame-time.ts';
import type { FileAddress, PlayerVideo } from '../../script-types.ts';
import { makeFaceFollower } from './face-follower.ts';
import { openFaceVideo } from './face-video.ts';
import type { SceneFace, SceneMedia, SceneStart } from './playback-parts.ts';
import { drawSlideOnce, fontFamily } from './slide-canvas.ts';
import { decodeClip } from './web-sound.ts';

function addressOf(list: FileAddress[], file: string): string {
  const found = list.find((one) => one.file === file);
  if (found === undefined) {
    throw new Error(`the server gave no address for ${file}`);
  }
  return found.url;
}

// By address: every scene uses the same few fonts, so they stay loaded.
const loadedFonts = new Map<string, Promise<void>>();

function loadFont(file: string, url: string): Promise<void> {
  const known = loadedFonts.get(url);
  if (known !== undefined) {
    return known;
  }
  const loading = new FontFace(fontFamily(file), `url(${url})`).load().then((font) => {
    document.fonts.add(font);
  });
  loadedFonts.set(url, loading);
  // So that the next Play tries again.
  loading.catch(() => loadedFonts.delete(url));
  return loading;
}

function fontFilesOf(manifest: RenderManifest, scene: ManifestScene): string[] {
  const drawnWith = scene.drawing?.texts.map((text) => text.font_file) ?? [];
  return [...new Set([manifest.font.file_name, ...drawnWith])];
}

// The slide's own picture, or the pictures that are drawn on it. Each once.
function pictureFilesOf(scene: ManifestScene): string[] {
  const placed = [scene.picture, ...(scene.drawing?.pictures ?? []).map((one) => one.picture), scene.drawing?.logo?.picture];
  return [...new Set(placed.flatMap((picture) => (picture === undefined ? [] : [picture.path])))];
}

async function fetchFile(url: string, signal: AbortSignal): Promise<Response> {
  const response = await fetch(url, { signal });
  if (!response.ok) {
    throw new Error(`status ${response.status}`);
  }
  return response;
}

async function loadPicture(url: string, signal: AbortSignal): Promise<ImageBitmap> {
  const response = await fetchFile(url, signal);
  // FFmpeg takes the numbers in the file as they are, so no colour profile is applied here either.
  return createImageBitmap(await response.blob(), { colorSpaceConversion: 'none' });
}

async function loadSlide(video: PlayerVideo, scene: ManifestScene, sceneNumber: number, signal: AbortSignal): Promise<HTMLCanvasElement> {
  const { manifest } = video;
  const fonts = fontFilesOf(manifest, scene).map((file) => loadFont(file, addressOf(video.fonts, file)));
  await Promise.all(fonts).catch(() => {
    throw new Error(`The letters of scene ${sceneNumber} could not be loaded, so it is not shown. Press Play to try again.`);
  });
  // One after the other, so that when one fails, those before it are known and can be let go.
  const loaded = new Map<string, ImageBitmap>();
  try {
    for (const file of pictureFilesOf(scene)) {
      loaded.set(file, await loadPicture(addressOf(video.pictures, file), signal));
    }
  } catch {
    loaded.forEach((picture) => picture.close());
    throw new Error(`The picture of scene ${sceneNumber} could not be loaded, so it is not shown. Press Play to try again.`);
  }
  const slide = drawSlideOnce(manifest, scene, loaded);
  loaded.forEach((picture) => picture.close());
  return slide;
}

async function loadSound(video: PlayerVideo, scene: ManifestScene, sceneNumber: number, signal: AbortSignal): Promise<Pick<SceneMedia<never, AudioBuffer>, 'clip' | 'soundProblem' | 'isClipMissing'>> {
  if (scene.audio === undefined) {
    return { clip: null, soundProblem: null, isClipMissing: false };
  }
  let bytes: ArrayBuffer;
  try {
    const response = await fetchFile(addressOf(video.clips, scene.audio.path), signal);
    bytes = await response.arrayBuffer();
    signal.throwIfAborted();
  } catch {
    return { clip: null, soundProblem: `The audio of scene ${sceneNumber} could not be loaded, so the scene is silent here. Pause and press Play to try again.`, isClipMissing: true };
  }
  try {
    return { clip: await decodeClip(bytes), soundProblem: null, isClipMissing: false };
  } catch {
    return { clip: null, soundProblem: `This browser cannot play the audio file of scene ${sceneNumber}, so the scene is silent here. The video has its sound.`, isClipMissing: false };
  }
}

// Calls the action later, unless the function it gives is called first.
function after(seconds: number, action: () => void): () => void {
  const timer = setTimeout(action, seconds * 1000);
  return () => clearTimeout(timer);
}

// Ends when the first picture that is needed can be drawn, or when it is known that none will come.
// Never for a scene that is dropped meanwhile; nobody waits for that one.
async function loadFace(video: PlayerVideo, scene: ManifestScene, sceneNumber: number, signal: AbortSignal, start: SceneStart<HTMLCanvasElement>): Promise<SceneFace<HTMLCanvasElement> | null> {
  const { presenter } = scene;
  if (presenter === undefined) {
    return null;
  }
  const url = addressOf(video.presenters, presenter.path);
  const size = { width: presenter.width_px, height: presenter.height_px };
  return new Promise((resolve) => {
    const face = makeFaceFollower<HTMLCanvasElement>({
      sceneNumber,
      lastPicture: presenterPictureCount(presenter, FPS) - 1,
      openVideo: (events) => openFaceVideo(url, size, events),
      isPageHidden: () => document.hidden,
      after,
      onChange: () => {
        resolve(face);
        start.onFaceChange();
      },
    });
    signal.addEventListener('abort', face.close);
    face.follow({ pictureIndex: start.pictureIndex, soundAt: null });
  });
}

export async function loadSceneMedia(video: PlayerVideo, sceneIndex: number, signal: AbortSignal, start: SceneStart<HTMLCanvasElement>): Promise<SceneMedia<HTMLCanvasElement, AudioBuffer>> {
  const scene = video.manifest.scenes[sceneIndex];
  if (scene === undefined) {
    throw new Error(`the video has no scene ${sceneIndex + 1}`);
  }
  const sceneNumber = sceneIndex + 1;
  const [slide, sound, face] = await Promise.all([
    start.knownSlide ?? loadSlide(video, scene, sceneNumber, signal),
    loadSound(video, scene, sceneNumber, signal),
    loadFace(video, scene, sceneNumber, signal, start),
  ]);
  return { slide, ...sound, face };
}
