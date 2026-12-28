// Where the speaker's face goes: which part of the camera picture is shown, and where in the
// frame. Decided once, when the manifest is compiled. Everything is in fractions.
import { largestCaptionBandTop } from '../../contracts/src/render-manifest.ts';
import type { CaptionStyle, Rect, ScenePresenter } from '../../contracts/src/render-manifest.ts';

export const PRESENTER_CORNERS = ['bottom_right', 'bottom_left', 'top_right', 'top_left'] as const;
export const PRESENTER_SIZES = ['small', 'medium', 'large'] as const;
export type PresenterCorner = (typeof PRESENTER_CORNERS)[number];
export type PresenterSize = (typeof PRESENTER_SIZES)[number];

// One scene's camera file, checked by the caller. The path is relative to the job folder.
export interface PresenterFace {
  path: string;
  sha256: string;
  durationMs: number;
  widthPx: number;
  heightPx: number;
  // Of the sound recorded with it. With any other audio the lips would not match.
  audioSha256: string;
}

// Which faces the video shows, by scene id, and where.
export interface PresenterChoice {
  corner: PresenterCorner;
  size: PresenterSize;
  faces: ReadonlyMap<string, PresenterFace>;
}

// The side of the square, as a fraction of the frame height.
const SIDE_BY_SIZE: Readonly<Record<PresenterSize, number>> = { small: 0.22, medium: 0.3, large: 0.38 };

const HEIGHT_OVER_WIDTH = 9 / 16;

// Between a bottom corner and the caption band: 5.4 px at 1080p, 3.6 px at 720p, which is more
// than rounding to even pixels can move an edge.
const CAPTION_GAP = 0.005;

// The largest square in the middle of the camera picture, in fractions of that picture.
export function presenterCrop(widthPx: number, heightPx: number): Rect {
  const sidePx = Math.min(widthPx, heightPx);
  const w = sidePx / widthPx;
  const h = sidePx / heightPx;
  return { x: (1 - w) / 2, y: (1 - h) / 2, w, h };
}

// The captions keep the same margin on every side, so the face lines up with them. A bottom
// corner sits above the largest caption, whether or not one is shown.
export function presenterRect(corner: PresenterCorner, size: PresenterSize, style: CaptionStyle): Rect {
  const h = SIDE_BY_SIZE[size];
  const w = h * HEIGHT_OVER_WIDTH;
  const margin = style.safe_margin;
  const isLeft = corner === 'bottom_left' || corner === 'top_left';
  const isTop = corner === 'top_left' || corner === 'top_right';
  const x = isLeft ? margin : 1 - margin - w;
  const y = isTop ? margin : largestCaptionBandTop(style) - CAPTION_GAP - h;
  return { x, y, w, h };
}

export function scenePresenter(face: PresenterFace, choice: PresenterChoice, style: CaptionStyle): ScenePresenter {
  return {
    path: face.path,
    sha256: face.sha256,
    duration_ms: face.durationMs,
    width_px: face.widthPx,
    height_px: face.heightPx,
    crop: presenterCrop(face.widthPx, face.heightPx),
    rect: presenterRect(choice.corner, choice.size, style),
  };
}
