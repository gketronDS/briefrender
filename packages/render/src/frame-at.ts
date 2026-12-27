// What any one frame of the video shows (D9). This is the only place that decides where the
// caption band, its lines and the watermark go; the FFmpeg lowering converts these fractions
// to pixels and decides nothing, and the script editor's player draws from the same function.
// All positions are fractions: x and widths of the frame width, y and heights of its height.
import type { Cue, Rect, RenderManifest, ScenePicture, SlideDrawing, Viewport } from '../../contracts/src/render-manifest.ts';
import { shownRect, viewportAt } from './camera.ts';

export interface CaptionLineView {
  text: string;
  centerX: number;
  baselineY: number;
}

export interface CaptionView {
  cueIndex: number;
  // Fraction of the frame height.
  fontSize: number;
  band: Rect;
  lines: CaptionLineView[];
}

export interface WatermarkView {
  text: string;
  fontSize: number;
  band: Rect;
  // The text's right edge.
  rightX: number;
  baselineY: number;
  textOpacity: number;
  bandOpacity: number;
}

export interface FrameView {
  frame: number;
  sceneIndex: number;
  sceneId: string;
  sceneFrame: number;
  // One of the two is null, never both.
  picture: ScenePicture | null;
  drawing: SlideDrawing | null;
  pictureRect: Rect;
  viewport: Viewport;
  shownRect: Rect;
  // The cue covering this frame, whether or not captions are burned in.
  caption: CaptionView | null;
  watermark: WatermarkView | null;
}

// The frame's height over its width. Sizes in em are multiplied by the font size (a fraction
// of the height) and then by this to become fractions of the width.
const HEIGHT_OVER_WIDTH = 9 / 16;

export function captionLayout(manifest: RenderManifest, cue: Cue): CaptionView {
  const style = manifest.captions.style;
  const fontSize = style.font_size;
  const ascender = manifest.font.ascender_em;
  const descender = manifest.font.descender_em;

  const lineBox = style.line_height * fontSize;
  const bandHeight = cue.lines.length * lineBox + 2 * style.padding_y_em * fontSize;
  // The band's bottom sits on the safe margin.
  const bandY = 1 - style.safe_margin - bandHeight;
  const widestEm = Math.max(...cue.lines.map((line) => line.width_em));
  const bandWidth = (widestEm + 2 * style.padding_x_em) * fontSize * HEIGHT_OVER_WIDTH;
  const band = { x: (1 - bandWidth) / 2, y: bandY, w: bandWidth, h: bandHeight };

  // Each line's glyph box (ascender to descender) is centred in its line box; the baseline
  // is the ascender's height below the glyph box's top.
  const glyphHeight = (ascender - descender) * fontSize;
  const lines = cue.lines.map((line, lineIndex) => {
    const lineTop = bandY + style.padding_y_em * fontSize + lineIndex * lineBox;
    const baselineY = lineTop + (lineBox - glyphHeight) / 2 + ascender * fontSize;
    return { text: line.text, centerX: 0.5, baselineY };
  });
  return { cueIndex: cue.index, fontSize, band, lines };
}

// The gap between the caption band's bottom and the watermark band's top, as a fraction of the
// frame height: 5.4 px at 1080p, 3.6 px at 720p (more than the 1 px the lowering's rounding
// can move an edge).
export const WATERMARK_GAP = 0.005;

// The watermark band sits wholly in the bottom margin strip, below the caption band, so the
// two bands never intersect, however wide either is. Its top is the caption band's bottom
// (1 - safe_margin) plus the gap; its right edge is on the side margin (1 - safe_margin).
// At the compiler's size (1/45 of the height, 24 px at 1080p) the band is about 0.040 of the
// height and the strip below the gap is 0.045, so the band ends inside the frame without
// making the text smaller.
export function watermarkLayout(manifest: RenderManifest): WatermarkView | null {
  const watermark = manifest.watermark;
  if (watermark === null) {
    return null;
  }
  const margin = manifest.captions.style.safe_margin;
  const fontSize = watermark.font_size;
  const ascender = manifest.font.ascender_em;
  const descender = manifest.font.descender_em;

  const captionBandBottom = 1 - margin;
  const bandTop = captionBandBottom + WATERMARK_GAP;
  const rightEdge = 1 - margin;
  const bandWidth = (watermark.width_em + 2 * watermark.padding_em) * fontSize * HEIGHT_OVER_WIDTH;
  const bandHeight = (ascender - descender + 2 * watermark.padding_em) * fontSize;
  const band = { x: rightEdge - bandWidth, y: bandTop, w: bandWidth, h: bandHeight };
  return {
    text: watermark.text,
    fontSize,
    band,
    rightX: rightEdge - watermark.padding_em * fontSize * HEIGHT_OVER_WIDTH,
    // The padding and the ascender sit above the baseline.
    baselineY: bandTop + (watermark.padding_em + ascender) * fontSize,
    textOpacity: watermark.text_opacity,
    bandOpacity: watermark.band_opacity,
  };
}

export function frameAt(manifest: RenderManifest, frame: number): FrameView {
  if (!Number.isInteger(frame) || frame < 0 || frame >= manifest.total_frames) {
    throw new RangeError(`frame ${frame} is not a frame of this video (0 to ${manifest.total_frames - 1})`);
  }
  // Scenes are back to back, so the first one that ends after this frame holds it.
  const sceneIndex = manifest.scenes.findIndex((candidate) => frame < candidate.first_frame + candidate.frame_count);
  const scene = manifest.scenes[sceneIndex];
  if (scene === undefined) {
    throw new RangeError(`no scene covers frame ${frame}`);
  }
  const sceneFrame = frame - scene.first_frame;
  const viewport = viewportAt(scene.camera.segments, sceneFrame);
  const coveringCue = manifest.captions.cues.find((cue) => cue.start_frame <= frame && frame < cue.end_frame);
  return {
    frame,
    sceneIndex,
    sceneId: scene.id,
    sceneFrame,
    picture: scene.picture ?? null,
    drawing: scene.drawing ?? null,
    pictureRect: scene.picture_rect,
    viewport,
    shownRect: shownRect(viewport),
    caption: coveringCue === undefined ? null : captionLayout(manifest, coveringCue),
    watermark: watermarkLayout(manifest),
  };
}
