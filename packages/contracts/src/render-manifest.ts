// The render manifest contract: everything a video shows, decided once, in whole frames.
// The compiler (packages/render/src/compile-manifest.ts) writes it from deck.json and plan.json;
// the export (and later the browser preview) only reads it.
//
// Unlike the Deck and VideoPlan contracts, every object here is `z.strictObject`: the manifest
// is written and read only by this code, so an unknown key can only be a bug, never a field
// from a newer writer that should survive a round trip.
import { z } from 'zod';

export const RENDER_MANIFEST_FORMAT = 'briefrender-render-manifest/1';
export const RENDER_FPS = 30;

const HEX_SHA256 = /^[0-9a-f]{64}$/;
const HEX_COLOR = /^#[0-9a-f]{6}$/;
const frameNumber = z.number().int().min(0);
const frameCount = z.number().int().min(1);

// Fractions of the frame: x and w of its width, y and h of its height.
export const RectSchema = z.strictObject({ x: z.number(), y: z.number(), w: z.number(), h: z.number() });

// Top-left of the camera window in frame fractions; the window is 1/zoom of the width and of the height.
export const ViewportSchema = z.strictObject({
  zoom: z.number().min(1).max(10),
  x: z.number().min(0).max(1),
  y: z.number().min(0).max(1),
});

// Frames counted from the scene's first frame; end exclusive.
export const CameraSegmentSchema = z.strictObject({
  scene_start_frame: frameNumber,
  scene_end_frame: frameCount,
  from: ViewportSchema,
  to: ViewportSchema,
});

export const ScenePictureSchema = z.strictObject({
  // Relative to the job folder, with '/' separators.
  path: z.string(),
  sha256: z.string().regex(HEX_SHA256),
  width_px: z.number().int().min(1),
  height_px: z.number().int().min(1),
});

// Fractions that stay inside the frame.
const fraction = z.number().min(0).max(1);
const InnerRectSchema = z.strictObject({ x: fraction, y: fraction, w: fraction, h: fraction });
// A plain file name in packages/render/fonts, never a path.
const fontFileName = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/);

export const DrawnRectangleSchema = InnerRectSchema.extend({ color: z.string().regex(HEX_COLOR) });

// One line of text, already broken: nothing after the compiler decides where a line ends.
export const DrawnTextSchema = z.strictObject({
  text: z.string().min(1).max(2_000).regex(/^[^\n\r]*$/, 'must be one line'),
  font_file: fontFileName,
  // Fraction of the frame height.
  font_size: fraction,
  color: z.string().regex(HEX_COLOR),
  align: z.enum(['left', 'center']),
  // The line's left edge, or its middle when it is centred.
  x: fraction,
  baseline_y: fraction,
});

// A slide with no picture, as instructions: fill the background, then draw the rectangles, the
// texts and the logo, each list in order.
export const SlideDrawingSchema = z.strictObject({
  background_color: z.string().regex(HEX_COLOR),
  rectangles: z.array(DrawnRectangleSchema).max(60),
  texts: z.array(DrawnTextSchema).max(120),
  logo: z.strictObject({ picture: ScenePictureSchema, rect: InnerRectSchema }).nullable(),
});

export const DrawingFontSchema = z.strictObject({ file_name: fontFileName, sha256: z.string().regex(HEX_SHA256) });

export const ManifestSceneSchema = z.strictObject({
  id: z.string(),
  source_unit_id: z.string(),
  // Frame of the whole video on which this scene starts.
  first_frame: frameNumber,
  frame_count: frameCount,
  // Where the scene's length came from. An open string: 'plan_estimate' today, measured audio later.
  timing_source: z.string().min(1),
  // What the scene shows: exactly one of the two (checkManifestSpans). Optional, not null, so
  // that manifests written before `drawing` existed still parse.
  picture: ScenePictureSchema.optional(),
  drawing: SlideDrawingSchema.optional(),
  // Where the slide sits in the frame (a picture that is not 16:9 is fitted, not squashed).
  picture_rect: RectSchema,
  camera: z.strictObject({
    interpolation: z.literal('linear'),
    segments: z.array(CameraSegmentSchema).min(1),
  }),
});

// width_em: the sum of the font's advance widths for the line, divided by its units per em.
export const CueLineSchema = z.strictObject({ text: z.string().min(1), width_em: z.number().min(0) });

// Frames of the whole video; end exclusive.
export const CueSchema = z.strictObject({
  index: z.number().int().min(1),
  scene_id: z.string(),
  start_frame: frameNumber,
  end_frame: frameCount,
  lines: z.array(CueLineSchema).min(1).max(2),
});

export const CaptionStyleSchema = z.strictObject({
  // Fraction of the frame height.
  font_size: z.number().positive(),
  // Times the font size.
  line_height: z.number().positive(),
  max_lines: z.number().int().min(1),
  max_chars_per_line: z.number().int().min(1),
  max_line_width_em: z.number().positive(),
  // Fraction of each side of the frame kept clear.
  safe_margin: z.number().min(0),
  padding_x_em: z.number().min(0),
  padding_y_em: z.number().min(0),
  text_color: z.string().regex(HEX_COLOR),
  band_color: z.string().regex(HEX_COLOR),
  band_opacity: z.number().min(0).max(1),
});

// What the watermark is. Where it goes is decided by frameAt (packages/render/src/frame-at.ts)
// from the caption style, so it can never overlap the caption band.
export const WatermarkSchema = z.strictObject({
  text: z.string().min(1),
  width_em: z.number().min(0),
  // Fraction of the frame height.
  font_size: z.number().positive(),
  padding_em: z.number().min(0),
  text_opacity: z.number().min(0).max(1),
  band_opacity: z.number().min(0).max(1),
});

export const ManifestFontSchema = z.strictObject({
  family: z.string(),
  file_name: z.string(),
  sha256: z.string().regex(HEX_SHA256),
  units_per_em: z.number().int().min(1),
  ascender_em: z.number(),
  // Below the baseline, so negative.
  descender_em: z.number().max(0),
});

export const RenderManifestSchema = z.strictObject({
  format: z.literal(RENDER_MANIFEST_FORMAT),
  plan_id: z.string(),
  plan_revision: z.number().int(),
  deck_id: z.string(),
  fps: z.literal(RENDER_FPS),
  aspect: z.strictObject({ width: z.literal(16), height: z.literal(9) }),
  canvas_color: z.string().regex(HEX_COLOR),
  total_frames: frameCount,
  // The caption font.
  font: ManifestFontSchema,
  // The fonts the drawings use. Absent when no scene has a drawing.
  drawing_fonts: z.array(DrawingFontSchema).max(20).optional(),
  scenes: z.array(ManifestSceneSchema).min(1),
  captions: z.strictObject({
    burned_in: z.boolean(),
    style: CaptionStyleSchema,
    cues: z.array(CueSchema),
  }),
  watermark: WatermarkSchema.nullable(),
});

export type Rect = z.output<typeof RectSchema>;
export type Viewport = z.output<typeof ViewportSchema>;
export type CameraSegment = z.output<typeof CameraSegmentSchema>;
export type ScenePicture = z.output<typeof ScenePictureSchema>;
export type DrawnRectangle = z.output<typeof DrawnRectangleSchema>;
export type DrawnText = z.output<typeof DrawnTextSchema>;
export type SlideDrawing = z.output<typeof SlideDrawingSchema>;
export type DrawingFont = z.output<typeof DrawingFontSchema>;
export type ManifestScene = z.output<typeof ManifestSceneSchema>;
export type CueLine = z.output<typeof CueLineSchema>;
export type Cue = z.output<typeof CueSchema>;
export type CaptionStyle = z.output<typeof CaptionStyleSchema>;
export type Watermark = z.output<typeof WatermarkSchema>;
export type ManifestFont = z.output<typeof ManifestFontSchema>;
export type RenderManifest = z.output<typeof RenderManifestSchema>;

function broken(rule: string): never {
  throw new Error(`manifest: ${rule}`);
}

function checkSceneSpans(manifest: RenderManifest): void {
  const seenIds = new Set<string>();
  let nextFirstFrame = 0;
  for (const scene of manifest.scenes) {
    if (seenIds.has(scene.id)) {
      broken(`scene id ${scene.id} is used twice`);
    }
    seenIds.add(scene.id);
    if (scene.first_frame !== nextFirstFrame) {
      broken(`scene ${scene.id} starts at frame ${scene.first_frame}, not ${nextFirstFrame}`);
    }
    nextFirstFrame = scene.first_frame + scene.frame_count;
  }
  if (manifest.total_frames !== nextFirstFrame) {
    broken(`total_frames is ${manifest.total_frames}, but the scenes end at frame ${nextFirstFrame}`);
  }
}

function checkScenePictures(manifest: RenderManifest): void {
  const fontFiles = new Set((manifest.drawing_fonts ?? []).map((font) => font.file_name));
  for (const scene of manifest.scenes) {
    if ((scene.picture === undefined) === (scene.drawing === undefined)) {
      broken(`scene ${scene.id} must have a picture or a drawing, and not both`);
    }
    const unlisted = scene.drawing?.texts.find((text) => !fontFiles.has(text.font_file));
    if (unlisted !== undefined) {
      broken(`scene ${scene.id} draws with ${unlisted.font_file}, which drawing_fonts does not list`);
    }
  }
}

function checkCameraSpans(manifest: RenderManifest): void {
  for (const scene of manifest.scenes) {
    let nextStart = 0;
    for (const segment of scene.camera.segments) {
      if (segment.scene_start_frame !== nextStart) {
        broken(`scene ${scene.id} has a camera segment starting at ${segment.scene_start_frame}, not ${nextStart}`);
      }
      if (segment.scene_end_frame <= segment.scene_start_frame) {
        broken(`scene ${scene.id} has a camera segment that ends where it starts`);
      }
      nextStart = segment.scene_end_frame;
    }
    if (nextStart !== scene.frame_count) {
      broken(`scene ${scene.id}'s camera segments end at ${nextStart}, not at its ${scene.frame_count} frames`);
    }
  }
}

function checkCueSpans(manifest: RenderManifest): void {
  const scenesById = new Map(manifest.scenes.map((scene) => [scene.id, scene]));
  let previousEnd = 0;
  manifest.captions.cues.forEach((cue, position) => {
    if (cue.index !== position + 1) {
      broken(`cue ${position + 1} has index ${cue.index}`);
    }
    const scene = scenesById.get(cue.scene_id);
    if (scene === undefined) {
      broken(`cue ${cue.index} names scene ${cue.scene_id}, which is not in the manifest`);
    }
    if (cue.start_frame >= cue.end_frame) {
      broken(`cue ${cue.index} ends where it starts`);
    }
    const sceneEnd = scene.first_frame + scene.frame_count;
    if (cue.start_frame < scene.first_frame || cue.end_frame > sceneEnd) {
      broken(`cue ${cue.index} is outside scene ${scene.id}`);
    }
    if (cue.start_frame < previousEnd) {
      broken(`cue ${cue.index} starts before cue ${cue.index - 1} ends`);
    }
    previousEnd = cue.end_frame;
  });
}

// The rules a schema cannot say: spans fill the video exactly, and each scene has one thing to
// show. Throws Error('manifest: <rule>') for the first broken rule.
export function checkManifestSpans(manifest: RenderManifest): void {
  checkSceneSpans(manifest);
  checkScenePictures(manifest);
  checkCameraSpans(manifest);
  checkCueSpans(manifest);
}

export function parseRenderManifest(raw: unknown): RenderManifest {
  const manifest = RenderManifestSchema.parse(raw);
  checkManifestSpans(manifest);
  return manifest;
}
