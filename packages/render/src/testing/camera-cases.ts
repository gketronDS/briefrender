// Reads the camera cases recorded from the reference's zoompan.py
// (see packages/render/fixtures/reference/README.md).
import { readFile } from 'node:fs/promises';
import type { BBox } from '../../../contracts/src/deck.ts';
import type { CameraSegment, Viewport } from '../../../contracts/src/render-manifest.ts';

interface RecordedSegment {
  start_frame: number;
  end_frame: number;
  from: Viewport;
  to: Viewport;
}

export interface RecordedMove {
  kind: string;
  bbox: BBox | null;
  start: number;
  duration: number;
}

export interface CameraCases {
  viewport: { name: string; input: BBox | null; output: Viewport }[];
  scene_frames: { name: string; input: { duration: number }; output: number }[];
  timeline: { name: string; input: { moves: RecordedMove[]; duration: number }; output: { total_frames: number; segments: RecordedSegment[] } }[];
}

const CASES_URL = new URL('../../fixtures/reference/camera-cases.json', import.meta.url);

// The file is trusted test data written by the recording script, so it is cast, not validated.
export async function readCameraCases(): Promise<CameraCases> {
  const text = await readFile(CASES_URL, 'utf8');
  return JSON.parse(text) as CameraCases;
}

// The recorded segments use the reference's names; the manifest says which frames they count from.
export function toManifestSegments(recorded: RecordedSegment[]): CameraSegment[] {
  return recorded.map((segment) => ({
    scene_start_frame: segment.start_frame,
    scene_end_frame: segment.end_frame,
    from: segment.from,
    to: segment.to,
  }));
}

export async function recordedTimeline(name: string): Promise<CameraSegment[]> {
  const cases = await readCameraCases();
  const found = cases.timeline.find((candidate) => candidate.name === name);
  if (found === undefined) {
    throw new Error(`no recorded timeline named ${name}`);
  }
  return toManifestSegments(found.output.segments);
}
