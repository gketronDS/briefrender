// Where a slide picture sits in the 16:9 frame. The reference squashes a slide that is not
// 16:9 into the frame; here it keeps its shape and is centred on the canvas colour (D7).
import type { BBox } from '../../contracts/src/deck.ts';
import type { Rect } from '../../contracts/src/render-manifest.ts';

// The picture's rectangle in frame fractions. The shapes are compared as integers
// (width * 9 against height * 16) so an exact 16:9 picture is never off by a rounding error.
// `heightShare` keeps the picture in the upper part of the frame, for example 0.8 of it.
export function fitPictureRect(widthPx: number, heightPx: number, heightShare = 1): Rect {
  const isWiderOrEqual = widthPx * 9 * heightShare >= heightPx * 16;
  if (isWiderOrEqual) {
    // Full width; bands above and below.
    const h = (heightPx * 16) / (widthPx * 9);
    return { x: 0, y: (heightShare - h) / 2, w: 1, h };
  }
  // Full height; bands left and right.
  const w = (widthPx * 9 * heightShare) / (heightPx * 16);
  return { x: (1 - w) / 2, y: 0, w, h: heightShare };
}

// A box in slide fractions (the plan's boxes) to frame fractions. For a 16:9 picture
// (rect 0, 0, 1, 1) the numbers come back unchanged, bit for bit, so the reference's camera
// cases still apply.
export function slideBoxToFrame(box: BBox, pictureRect: Rect): Rect {
  return {
    x: pictureRect.x + box.x * pictureRect.w,
    y: pictureRect.y + box.y * pictureRect.h,
    w: box.w * pictureRect.w,
    h: box.h * pictureRect.h,
  };
}
