// What any one frame of the video shows (D9). This is the only place that decides where the
// caption band, its lines and the watermark go; the FFmpeg lowering converts these fractions
// to pixels and decides nothing, and the browser preview will draw from the same function.
// All positions are fractions: x and widths of the frame width, y and heights of its height.
import type { Cue, Rect, RenderManifest, ScenePicture, Viewport } from '../../contracts/src/render-manifest.ts';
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
  picture: ScenePicture;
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

export function watermarkLayout(manifest: RenderManifest): WatermarkView | null {
  const watermark = manifest.watermark;
  if (watermark === null) {
    return null;
  }
  const fontSize = watermark.font_size;
  const descender = manifest.font.descender_em;
  const bandWidth = (watermark.width_em + 2 * watermark.padding_em) * fontSize * HEIGHT_OVER_WIDTH;
  const bandHeight = (manifest.font.ascender_em - descender + 2 * watermark.padding_em) * fontSize;
  const band = { x: watermark.right_edge - bandWidth, y: watermark.bottom_edge - bandHeight, w: bandWidth, h: bandHeight };
  return {
    text: watermark.text,
    fontSize,
    band,
    rightX: watermark.right_edge - watermark.padding_em * fontSize * HEIGHT_OVER_WIDTH,
    // The descender (negative) and the padding sit below the baseline.
    baselineY: watermark.bottom_edge - (watermark.padding_em - descender) * fontSize,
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
    picture: scene.picture,
    pictureRect: scene.picture_rect,
    viewport,
    shownRect: shownRect(viewport),
    caption: coveringCue === undefined ? null : captionLayout(manifest, coveringCue),
    watermark: watermarkLayout(manifest),
  };
}
