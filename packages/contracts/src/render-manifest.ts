// The render manifest contract: everything a video shows, decided once, in whole frames.
// The compiler (packages/render/src/compile-manifest.ts) writes it from deck.json and plan.json;
// the export and the script editor's player only read it.
//
// Unlike the Deck and VideoPlan contracts, every object here is `z.strictObject`: the manifest
// is written and read only by this code, so an unknown key can only be a bug, never a field
// from a newer writer that should survive a round trip.
import { z } from 'zod';
import { RENDER_FPS } from './render-fps.ts';

export { RENDER_FPS };

export const RENDER_MANIFEST_FORMAT = 'briefrender-render-manifest/1';
// One scene's audio is at most this long.
export const MAX_SCENE_AUDIO_MS = 120_000;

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

// A scene's narration clip, played from the scene's first frame.
export const SceneAudioSchema = z.strictObject({
  // Relative to the job folder, with '/' separators.
  path: z.string(),
  sha256: z.string().regex(HEX_SHA256),
  // The clip's measured length; the scene is at least this long.
  duration_ms: z.number().int().min(1).max(MAX_SCENE_AUDIO_MS),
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

const PlacedPictureSchema = z.strictObject({ picture: ScenePictureSchema, rect: InnerRectSchema });

// A slide with no picture of its own, as instructions: fill the background, then draw the
// rectangles, the texts, the pictures placed on it and the logo, each list in order.
export const SlideDrawingSchema = z.strictObject({
  background_color: z.string().regex(HEX_COLOR),
  rectangles: z.array(DrawnRectangleSchema).max(60),
  texts: z.array(DrawnTextSchema).max(120),
  // Absent when there are none, so a manifest without them is what it always was.
  pictures: z.array(PlacedPictureSchema).min(1).max(4).optional(),
  logo: PlacedPictureSchema.nullable(),
});

export const DrawingFontSchema = z.strictObject({ file_name: fontFileName, sha256: z.string().regex(HEX_SHA256) });

// The largest camera picture: the recording is made smaller to fit it, never larger.
export const MAX_PRESENTER_WIDTH_PX = 1280;
export const MAX_PRESENTER_HEIGHT_PX = 720;
// A camera file is as long as its take's sound to within one picture, so it may last one more.
export const MAX_PRESENTER_MS = MAX_SCENE_AUDIO_MS + Math.ceil(1000 / RENDER_FPS);

// H.264 at 4:2:0 stores one colour value for 2 x 2 pixels, so both sizes are even.
const evenSize = (max: number) => z.number().int().min(2).max(max).multipleOf(2);

// The speaker's face in a corner: a video with no sound at 30 pictures a second, recorded with
// the scene's audio. Scene frame k shows its picture k, and its last picture is held.
export const ScenePresenterSchema = z.strictObject({
  // Relative to the job folder, with '/' separators.
  path: z.string(),
  sha256: z.string().regex(HEX_SHA256),
  duration_ms: z.number().int().min(1).max(MAX_PRESENTER_MS),
  width_px: evenSize(MAX_PRESENTER_WIDTH_PX),
  height_px: evenSize(MAX_PRESENTER_HEIGHT_PX),
  // The part of the camera picture that is shown, in fractions of that picture.
  crop: InnerRectSchema,
  // Where it goes, in fractions of the frame. The scene's camera moves do not move it.
  rect: InnerRectSchema,
});

export const ManifestSceneSchema = z.strictObject({
  id: z.string(),
  source_unit_id: z.string(),
  // Frame of the whole video on which this scene starts.
  first_frame: frameNumber,
  frame_count: frameCount,
  // Where the scene's length came from. An open string: 'plan_estimate' or 'measured_audio' today.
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
  // Absent for a silent scene, and in every manifest written before audio existed.
  audio: SceneAudioSchema.optional(),
  // Only for a scene whose audio was recorded together with a camera picture.
  presenter: ScenePresenterSchema.optional(),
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

// The one audio track of the video: every scene's clip, padded with silence to its scene.
export const AudioTrackSchema = z.strictObject({
  codec: z.literal('aac'),
  // 48,000 samples a second is exactly 1,600 samples a frame, so scenes join with no rounding.
  sample_rate_hz: z.literal(48_000),
  channels: z.literal(1),
  bitrate_kbps: z.number().int().min(1),
  // Frames added after each clip, before the next scene starts.
  tail_frames: z.number().int().min(0),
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
  // Present exactly when some scene has audio; without it the video has no audio stream.
  audio_track: AudioTrackSchema.optional(),
});

export type Rect = z.output<typeof RectSchema>;
export type Viewport = z.output<typeof ViewportSchema>;
export type CameraSegment = z.output<typeof CameraSegmentSchema>;
export type ScenePicture = z.output<typeof ScenePictureSchema>;
export type SceneAudio = z.output<typeof SceneAudioSchema>;
export type ScenePresenter = z.output<typeof ScenePresenterSchema>;
export type AudioTrack = z.output<typeof AudioTrackSchema>;
export type DrawnRectangle = z.output<typeof DrawnRectangleSchema>;
export type DrawnText = z.output<typeof DrawnTextSchema>;
export type PlacedPicture = z.output<typeof PlacedPictureSchema>;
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

function checkAudio(manifest: RenderManifest): void {
  let someSceneHasAudio = false;
  for (const scene of manifest.scenes) {
    if (scene.audio === undefined) {
      continue;
    }
    someSceneHasAudio = true;
    // Compared as whole numbers (milliseconds times frames a second), so nothing is rounded.
    const audioIsLonger = scene.audio.duration_ms * RENDER_FPS > scene.frame_count * 1000;
    if (audioIsLonger) {
      broken(`scene ${scene.id}'s audio lasts longer than its ${scene.frame_count} frames`);
    }
  }
  const hasTrack = manifest.audio_track !== undefined;
  if (someSceneHasAudio && !hasTrack) {
    broken('a scene has audio but there is no audio_track');
  }
  if (hasTrack && !someSceneHasAudio) {
    broken('there is an audio_track but no scene has audio');
  }
}

// Where the caption band starts when a cue has every line it may have, as a fraction of the
// frame height. The watermark is always below the band.
export function largestCaptionBandTop(style: CaptionStyle): number {
  const heightEm = style.max_lines * style.line_height + 2 * style.padding_y_em;
  return 1 - style.safe_margin - heightEm * style.font_size;
}

// Room for the rounding of sums such as x + w, far below a pixel.
const FRACTION_TOLERANCE = 1e-9;
// Two shapes (width over height) this close look the same: 1 pixel in 100.
const SHAPE_TOLERANCE = 0.01;

function isInsideWhole(rect: Rect): boolean {
  const right = rect.x + rect.w;
  const bottom = rect.y + rect.h;
  return rect.w > 0 && rect.h > 0 && right <= 1 + FRACTION_TOLERANCE && bottom <= 1 + FRACTION_TOLERANCE;
}

function checkPresenters(manifest: RenderManifest): void {
  const bandTop = largestCaptionBandTop(manifest.captions.style);
  for (const scene of manifest.scenes) {
    const presenter = scene.presenter;
    if (presenter === undefined) {
      continue;
    }
    if (scene.audio === undefined) {
      broken(`scene ${scene.id} has a presenter but no audio, so its lips match nothing`);
    }
    const { crop, rect } = presenter;
    if (!isInsideWhole(crop) || !isInsideWhole(rect)) {
      broken(`scene ${scene.id}'s presenter is empty, or reaches outside its picture or the frame`);
    }
    const shownShape = (crop.w * presenter.width_px) / (crop.h * presenter.height_px);
    const drawnShape = (rect.w * manifest.aspect.width) / (rect.h * manifest.aspect.height);
    if (Math.abs(shownShape - drawnShape) > SHAPE_TOLERANCE * shownShape) {
      broken(`scene ${scene.id}'s presenter would be squashed`);
    }
    // Also when captions are not drawn, so that switching them does not move the face.
    if (rect.y + rect.h > bandTop + FRACTION_TOLERANCE) {
      broken(`scene ${scene.id}'s presenter reaches into the caption band`);
    }
  }
}

// The rules a schema cannot say: spans fill the video exactly, and each scene has
// one thing to show. Throws Error('manifest: <rule>')
// for the first broken rule, checking scenes, then what they show, then camera segments, then cues, then audio, then presenters.
export function checkManifestSpans(manifest: RenderManifest): void {
  checkSceneSpans(manifest);
  checkScenePictures(manifest);
  checkCameraSpans(manifest);
  checkCueSpans(manifest);
  checkAudio(manifest);
  checkPresenters(manifest);
}

export function parseRenderManifest(raw: unknown): RenderManifest {
  const manifest = RenderManifestSchema.parse(raw);
  checkManifestSpans(manifest);
  return manifest;
}
