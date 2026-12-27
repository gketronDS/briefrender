// A small, valid render manifest that tests across the render code share: two scenes
// (one 16:9 picture, one 4:3 picture fitted inside the frame) and two caption cues.
// The cue widths are the pinned font's real widths, so layout tests can use them.
import { RENDER_MANIFEST_FORMAT } from '../render-manifest.ts';
import type { RenderManifest, Viewport } from '../render-manifest.ts';

const FULL_FRAME: Viewport = { zoom: 1, x: 0, y: 0 };

// A fresh object on every call, so a test may change it freely.
export function sampleRenderManifest(): RenderManifest {
  return {
    format: RENDER_MANIFEST_FORMAT,
    plan_id: 'plan_sample',
    plan_revision: 0,
    deck_id: 'deck_sample',
    fps: 30,
    aspect: { width: 16, height: 9 },
    canvas_color: '#1a1a2e',
    total_frames: 90,
    font: {
      family: 'Inter SemiBold',
      file_name: 'Inter-SemiBold.otf',
      sha256: 'bd68706b7bf8b3c580ae57685a2116bb1704b3a9998309ccfec7cd486f8a593e',
      units_per_em: 2048,
      ascender_em: 0.96875,
      descender_em: -0.2412109375,
    },
    scenes: [
      {
        id: 'scn_01',
        source_unit_id: 'unit_1',
        first_frame: 0,
        frame_count: 60,
        timing_source: 'plan_estimate',
        picture: { path: 'assets/a.png', sha256: 'a'.repeat(64), width_px: 1920, height_px: 1080 },
        picture_rect: { x: 0, y: 0, w: 1, h: 1 },
        camera: {
          interpolation: 'linear',
          segments: [
            { scene_start_frame: 0, scene_end_frame: 30, from: { ...FULL_FRAME }, to: { ...FULL_FRAME } },
            { scene_start_frame: 30, scene_end_frame: 60, from: { ...FULL_FRAME }, to: { zoom: 2, x: 0.25, y: 0.25 } },
          ],
        },
      },
      {
        id: 'scn_02',
        source_unit_id: 'unit_2',
        first_frame: 60,
        frame_count: 30,
        timing_source: 'plan_estimate',
        picture: { path: 'assets/b.png', sha256: 'b'.repeat(64), width_px: 1920, height_px: 1440 },
        picture_rect: { x: 0.125, y: 0, w: 0.75, h: 1 },
        camera: {
          interpolation: 'linear',
          segments: [{ scene_start_frame: 0, scene_end_frame: 30, from: { zoom: 2, x: 0.5, y: 0.5 }, to: { zoom: 2, x: 0.5, y: 0.5 } }],
        },
      },
    ],
    captions: {
      burned_in: true,
      style: {
        font_size: 2 / 45,
        line_height: 1.3,
        max_lines: 2,
        max_chars_per_line: 42,
        max_line_width_em: 35,
        safe_margin: 0.05,
        padding_x_em: 0.5,
        padding_y_em: 0.35,
        text_color: '#ffffff',
        band_color: '#000000',
        band_opacity: 0.75,
      },
      cues: [
        { index: 1, scene_id: 'scn_01', start_frame: 0, end_frame: 45, lines: [{ text: 'Revenue: 100% up', width_em: 9.04296875 }] },
        {
          index: 2,
          scene_id: 'scn_01',
          start_frame: 45,
          end_frame: 60,
          lines: [
            { text: 'Line one', width_em: 4.09423828125 },
            { text: '"quoted" {braces}', width_em: 8.93896484375 },
          ],
        },
      ],
    },
    watermark: null,
  };
}
