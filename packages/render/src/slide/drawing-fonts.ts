// The font files that slides are drawn with. They are committed beside the caption font, so a
// text is drawn with exactly the letters it was measured with, on any machine.
import { fileURLToPath } from 'node:url';
import type { FontFace } from './text-fit.ts';

export const DRAWING_FONT_FOLDER: string = fileURLToPath(new URL('../../fonts/', import.meta.url));

// What the manifest records about a font, so an export can check it uses the same file.
export interface DrawingFontPin {
  file_name: string;
  sha256: string;
}

export function drawingFontPin(face: FontFace): DrawingFontPin {
  return { file_name: face.fileName, sha256: face.fileSha256 };
}
