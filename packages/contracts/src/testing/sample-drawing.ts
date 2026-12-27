// A small drawing, and the sample manifest with it in place of the first scene's picture.
import type { RenderManifest, SlideDrawing } from '../render-manifest.ts';
import { sampleRenderManifest } from './sample-render-manifest.ts';

// A fresh object on every call, so a test may change it freely.
export function sampleDrawing(): SlideDrawing {
  return {
    background_color: '#101820',
    rectangles: [{ x: 0.05, y: 0.5, w: 0.1, h: 0.25, color: '#f2a33a' }],
    texts: [
      { text: 'Hello', font_file: 'LiberationSans-Bold.ttf', font_size: 0.1, color: '#ffffff', align: 'left', x: 0.05, baseline_y: 0.3 },
      { text: "  100% 'q' \\ {x}: a,b;[c]", font_file: 'LiberationSans-Bold.ttf', font_size: 0.05, color: '#ffffff', align: 'center', x: 0.5, baseline_y: 0.45 },
    ],
    logo: null,
  };
}

export function drawnRenderManifest(): RenderManifest {
  const manifest = sampleRenderManifest();
  const [firstScene, ...otherScenes] = manifest.scenes;
  if (firstScene === undefined) {
    throw new Error('the sample manifest has no scenes');
  }
  const { picture: _picture, ...scene } = firstScene;
  return {
    ...manifest,
    drawing_fonts: [{ file_name: 'LiberationSans-Bold.ttf', sha256: 'c'.repeat(64) }],
    scenes: [{ ...scene, drawing: sampleDrawing() }, ...otherScenes],
  };
}
