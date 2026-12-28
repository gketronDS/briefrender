// A small deck with one picture and a plan of three scenes for it, as parsed JSON.
import type { LocalFile } from '../projects/deck-files.ts';

type Json = Record<string, unknown>;

const PICTURE_HASH = 'a'.repeat(64);

export const PICTURE: LocalFile = {
  path: 'assets/a.png', sourcePath: 'job/assets/a.png', sha256: PICTURE_HASH, sizeBytes: 3, mediaType: 'image/png',
};

export function sampleDeck(changes: Json = {}): Json {
  const background = { sha256: PICTURE_HASH, media_type: 'image/png', path: PICTURE.path };
  return { id: 'deck-1', source: {}, units: [{ id: 'u1', index: 1, kind: 'slide', background }], elements: {}, ...changes };
}

export function sampleScene(id: string, changes: Json = {}): Json {
  return { id, source_unit_id: 'u1', narration: { text: `About ${id}.` }, duration: 4, ...changes };
}

export function samplePlan(changes: Json = {}): Json {
  const scenes = [sampleScene('s1'), sampleScene('s2'), sampleScene('s3')];
  return { revision: 0, id: 'plan-1', job_id: 'deck-1', deck_id: 'deck-1', scenes, outline: 'Intro', total_duration: 12, fact_check: null, ...changes };
}

// A list in a list in a list …, `levels` deep.
export function nested(levels: number): unknown[] {
  let value: unknown[] = [];
  for (let level = 1; level < levels; level += 1) {
    value = [value];
  }
  return value;
}

// A deck as it is made from a brief: a brand with a logo, and a slide with no picture.
export function sampleBriefDeck(logo: LocalFile): Json {
  const colors = { background: '#ffffff', text: '#111111', accent: '#0055ff', muted: '#888888' };
  const logoReference = { sha256: logo.sha256, media_type: logo.mediaType, path: logo.path, url: null };
  const heading = { id: 'e1', kind: 'text', role: 'heading', bbox: { x: 0, y: 0, w: 1, h: 1 }, content_hash: 'x', text: 'Hello', fact_ids: ['f1'] };
  return {
    id: 'deck-1',
    source: { format: 'brief', facts: [{ id: 'f1', statement: 'Hello' }] },
    units: [{ id: 'u1', index: 1, kind: 'slide', background: null, element_ids: ['e1'] }],
    elements: { e1: heading },
    brand: { name: 'Acme', colors, font_family: 'Inter', logo: logoReference },
  };
}
