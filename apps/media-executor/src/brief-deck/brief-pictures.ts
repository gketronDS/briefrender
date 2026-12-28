// The pictures that a brief's slides name, read from the brief's own folder.
import { dirname, join } from 'node:path';
import type { Brief } from '../../../../packages/contracts/src/brief.ts';
import { quoted } from '../../../../packages/contracts/src/printable-text.ts';
import type { DeckIssue } from './deck-issues.ts';
import { loadPngInside } from './png-file.ts';
import type { PngPicture } from './png-file.ts';

// A full-page screenshot of a detailed page is a few MB.
const PICTURE_LIMITS = { maxBytes: 10_000_000, sizeLimit: '10 MB' };

// By the path the brief gives.
export type BriefPictures = ReadonlyMap<string, PngPicture>;

// `inputPaths`: the files that were read, so that a command never writes over them.
export type BriefPicturesLoading = { status: 'loaded'; pictures: BriefPictures; inputPaths: string[] } | { status: 'refused'; issues: DeckIssue[] };

export async function loadBriefPictures(brief: Brief, briefPath: string): Promise<BriefPicturesLoading> {
  const folder = dirname(briefPath);
  const pictures = new Map<string, PngPicture>();
  const issues: DeckIssue[] = [];
  for (const [index, slide] of brief.slides.entries()) {
    if (slide.kind !== 'code_beside_picture' || pictures.has(slide.picture.path)) {
      continue;
    }
    const { path } = slide.picture;
    const loading = await loadPngInside(folder, path, PICTURE_LIMITS);
    if (loading.status === 'loaded') {
      pictures.set(path, loading.picture);
    } else {
      issues.push({ code: 'picture_unusable', message: `Slide ${index + 1}, the picture ${quoted(path)} ${loading.problem}.` });
    }
  }
  if (issues.length > 0) {
    return { status: 'refused', issues };
  }
  return { status: 'loaded', pictures, inputPaths: [...pictures.keys()].map((path) => join(folder, path)) };
}
