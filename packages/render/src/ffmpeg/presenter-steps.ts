// The speaker's face in the FFmpeg run: which camera files are read, and the filters that cut
// one out and lay it over its scene. It comes after the scene's camera moves, so they do not
// move it, and before the captions and the watermark, which are drawn on the joined video.
import type { RenderManifest } from '../../../contracts/src/render-manifest.ts';
import { presenterPictureCount, presenterView } from '../frame-at.ts';
import { presenterPixels } from '../frame-pixels.ts';
import type { PixelSize } from '../frame-pixels.ts';
import type { PresenterStep, SceneSteps } from './run-plan.ts';

// The camera files in the order of FFmpeg's inputs: one for each scene that shows its speaker.
export function presenterPaths(manifest: RenderManifest): string[] {
  return manifest.scenes.flatMap((scene) => (scene.presenter === undefined ? [] : [scene.presenter.path]));
}

// Adds to each scene the face it shows. The first camera file is input `firstInput`.
export function addPresenters(scenes: SceneSteps[], manifest: RenderManifest, size: PixelSize, firstInput: number): SceneSteps[] {
  let nextInput = firstInput;
  return scenes.map((steps, sceneIndex) => {
    const scene = manifest.scenes[sceneIndex];
    if (scene?.presenter === undefined) {
      return steps;
    }
    const pixels = presenterPixels(presenterView(scene.presenter, 0, manifest.fps), size);
    // A picture after the scene's end is never shown.
    const pictures = Math.min(presenterPictureCount(scene.presenter, manifest.fps), scene.frame_count);
    const presenter: PresenterStep = { input: nextInput, pictures, ...pixels };
    nextInput += 1;
    return { ...steps, presenter };
  });
}

// As for the audio: the reader (mov, which also reads MP4) and the decoder are fixed, not guessed
// from the content, and nothing but local files can be opened. A rotation written in the file is
// not applied, because the cut is measured on the stored picture. One thread is fast enough for
// so small a picture (measured); with one per processor, on 4, each open file held 30 MB more.
const PRESENTER_INPUT = ['-protocol_whitelist', 'file', '-threads', '1', '-noautorotate', '-f', 'mov', '-c:v', 'h264'];

export function presenterInputArgs(expectedPaths: string[], realPaths: string[]): string[] {
  if (realPaths.length !== expectedPaths.length) {
    throw new Error(`the plan has ${expectedPaths.length} presenters, but ${realPaths.length} presenter paths were given`);
  }
  return realPaths.flatMap((path) => [...PRESENTER_INPUT, '-i', `file:${path}`]);
}

// Lays the face over the scene's finished frames, which `sceneFrames` (a chain without a label)
// makes at 1/30 s a frame.
export function presenterChain(sceneFrames: string, presenter: PresenterStep, sceneIndex: number): string {
  const { source, target } = presenter;
  const slideLabel = `[v${sceneIndex}]`;
  const faceLabel = `[p${sceneIndex}]`;
  const face = [
    // The pictures are numbered as they come, so picture k meets scene frame k whatever the
    // file's own clock says.
    'settb=1/30',
    'setpts=N',
    `trim=end_frame=${presenter.pictures}`,
    `crop=${source.width}:${source.height}:${source.x}:${source.y}`,
    // Converted by the file's own colour tags; nothing changes when they are the video's.
    `scale=${target.width}:${target.height}:flags=bicubic:out_color_matrix=bt709:out_range=tv`,
    'format=yuv420p',
    'setsar=1',
  ].join(',');
  // `overlay` goes on with the last picture when there are no more.
  const overlay = `overlay=x=${target.x}:y=${target.y}:eof_action=repeat`;
  return `${sceneFrames}${slideLabel};[${presenter.input}:v:0]${face}${faceLabel};${slideLabel}${faceLabel}${overlay}`;
}

// Checked only for a video that shows a speaker.
export const REQUIRED_PRESENTER_FILTERS: readonly string[] = ['crop'];
