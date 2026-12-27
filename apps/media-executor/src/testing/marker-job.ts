// A small job folder for export tests: three scenes over marker pictures (one 16:9, two 4:3),
// with camera moves, captions, a narration full of characters special to FFmpeg, and a scene
// with no narration. 240 frames in all.
import { createHash } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { parseDeck } from '../../../../packages/contracts/src/deck.ts';
import type { RenderManifest } from '../../../../packages/contracts/src/render-manifest.ts';
import { parseVideoPlan } from '../../../../packages/contracts/src/video-plan.ts';
import { compileManifest, scenePicturePaths } from '../../../../packages/render/src/compile-manifest.ts';
import type { CompileOptions, PictureSize } from '../../../../packages/render/src/compile-manifest.ts';
import type { PresenterChoice } from '../../../../packages/render/src/presenter-layout.ts';
import type { SceneClip } from '../../../../packages/render/src/scene-timing.ts';
import { loadCaptionFontMetrics } from '../../../../packages/render/src/font-metrics.ts';
import { readPngSize } from '../slide-images.ts';
import { writeMarkerPicture } from './markers.ts';

export const MARKER_PICTURE_16X9 = 'assets/markers-16x9.png';
export const MARKER_PICTURE_4X3 = 'assets/markers-4x3.png';

async function sha256Of(path: string): Promise<string> {
  return createHash('sha256').update(await readFile(path)).digest('hex');
}

function unit(id: string, index: number, path: string, sha256: string) {
  return { id, index, kind: 'slide', background: { sha256, media_type: 'image/png', path, url: null }, element_ids: [], text_context: '', speaker_notes: '' };
}

function move(kind: string, bbox: { x: number; y: number; w: number; h: number } | null, start: number, duration: number) {
  return { kind, element_id: null, bbox, start, duration };
}

function scene(id: string, unitId: string, duration: number, narration: string, moves: ReturnType<typeof move>[]) {
  return { id, source_unit_id: unitId, background: null, element_ids: [], narration: { text: narration, evidence_refs: [], duration: null, audio: null }, focus_order: moves, duration };
}

export async function writeMarkerJob(folder: string): Promise<void> {
  await mkdir(join(folder, 'assets'), { recursive: true });
  await writeMarkerPicture(join(folder, MARKER_PICTURE_16X9), 1920, 1080);
  await writeMarkerPicture(join(folder, MARKER_PICTURE_4X3), 1920, 1440);
  const sha16x9 = await sha256Of(join(folder, MARKER_PICTURE_16X9));
  const sha4x3 = await sha256Of(join(folder, MARKER_PICTURE_4X3));

  const deck = {
    schema_version: 1,
    revision: 0,
    id: 'deck_markers',
    source: { filename: 'markers.pptx' },
    units: [unit('unit_1', 0, MARKER_PICTURE_16X9, sha16x9), unit('unit_2', 1, MARKER_PICTURE_4X3, sha4x3), unit('unit_3', 2, MARKER_PICTURE_4X3, sha4x3)],
    elements: {},
  };
  const scenes = [
    scene('scn_01', 'unit_1', 4, 'Revenue climbs steadily across the four quarters.', [
      move('hold', null, 0, 0.5),
      move('zoom_in', { x: 0.1, y: 0.2, w: 0.3, h: 0.3 }, 0.5, 1),
      move('pan', { x: 0.105, y: 0.203, w: 0.3, h: 0.3 }, 1.5, 2),
      move('zoom_out', null, 3.5, 0.5),
    ]),
    scene('scn_02', 'unit_2', 3, String.raw`- Costs: 100% {below} "revenue" \ fine.`, [
      move('zoom_in', { x: 0.45, y: 0.45, w: 0.1, h: 0.05 }, 0, 1),
      move('pan', { x: 0.452, y: 0.451, w: 0.1, h: 0.05 }, 1, 2),
    ]),
    scene('scn_03', 'unit_3', 1, '', [move('hold', null, 0, 1)]),
  ];
  const plan = { schema_version: 1, revision: 0, id: 'plan_markers', job_id: 'job_markers', deck_id: 'deck_markers', scenes, total_duration: 8 };
  await writeFile(join(folder, 'deck.json'), JSON.stringify(deck, null, 2) + '\n');
  await writeFile(join(folder, 'plan.json'), JSON.stringify(plan, null, 2) + '\n');
}

// Reads the job back and compiles it the way the render command does.
export async function compileMarkerJob(
  folder: string,
  options: CompileOptions,
  clips?: ReadonlyMap<string, SceneClip>,
  presenter?: PresenterChoice,
): Promise<RenderManifest> {
  const deck = parseDeck(JSON.parse(await readFile(join(folder, 'deck.json'), 'utf8')));
  const plan = parseVideoPlan(JSON.parse(await readFile(join(folder, 'plan.json'), 'utf8')));
  const pictureSizes = new Map<string, PictureSize>();
  for (const path of scenePicturePaths(deck, plan)) {
    const size = readPngSize(new Uint8Array(await readFile(join(folder, path))));
    if (size !== null) {
      pictureSizes.set(path, size);
    }
  }
  const result = compileManifest({ deck, plan, pictureSizes, metrics: await loadCaptionFontMetrics(), options, clips, presenter });
  if (result.status !== 'ready') {
    throw new Error(`the marker job did not compile: ${JSON.stringify(result.issues)}`);
  }
  return result.manifest;
}
