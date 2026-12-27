// Reads what the story step needs from a project's folder.
import { join } from 'node:path';
import { parseDeck } from '../../../packages/contracts/src/deck.ts';
import { MAX_SOURCE_BYTES, SOURCE_MATERIAL_FILE, parseSourceMaterial, readSourceMaterial } from '../../../packages/contracts/src/source-material.ts';
import type { SourceMaterial, SourceMaterialReading } from '../../../packages/contracts/src/source-material.ts';
import { MAX_STORY_BYTES, STORY_FILE, readStoryBytes } from '../../../packages/contracts/src/story.ts';
import type { Story } from '../../../packages/contracts/src/story.ts';
import { readFileSafely } from '../../media-executor/src/brief-deck/safe-file.ts';
import type { FileReading } from '../../media-executor/src/brief-deck/safe-file.ts';
import { materialFromDeck } from '../../orchestrator/story/material-from-deck.ts';
import { materialSha256 } from '../../orchestrator/story/preview-story.ts';
import { firstProblem } from './input-problem.ts';
import type { StoryRefusal, StoryRefusalCode } from './story-results.ts';

export const DECK_FILE = 'deck.json';
// A deck repeats a file's text in several forms, so it is larger than the file's words.
const MAX_DECK_BYTES = 64_000_000;

export function refusal(code: StoryRefusalCode, message: string): StoryRefusal {
  return { status: 'refused', code, message, cost: null };
}

// The source in this folder. A deck.json made from a file comes first: it is newer than the
// source.json that an earlier proposal kept. One made from a brief is Briefrender's own work and
// no source. A source.json that no proposal wrote and that is about another file is refused beside
// a deck: nobody can tell which of the two is meant, and a proposal would overwrite it.
export async function readFolderSource(folder: string): Promise<{ material: SourceMaterial } | StoryRefusal> {
  const fromDeck = await readDeckSource(join(folder, DECK_FILE));
  if (fromDeck !== null) {
    const source = resultOf(fromDeck);
    if ('material' in source && !(await mayIgnoreSourceFile(folder, source.material))) {
      return refusal('source_unusable', `This folder holds two sources, ${DECK_FILE} and ${SOURCE_MATERIAL_FILE}. Remove the one that the story is not about.`);
    }
    return source;
  }
  const reading = await readFileSafely(join(folder, SOURCE_MATERIAL_FILE), { maxBytes: MAX_SOURCE_BYTES });
  if (isMissing(reading)) {
    return refusal('no_source', 'There is nothing to make a story from yet: this folder holds no source that was read.');
  }
  if (reading.status === 'failed') {
    return refusal('source_unusable', `The source cannot be read: ${SOURCE_MATERIAL_FILE} is too large, or is no file that can be opened.`);
  }
  return resultOf(readSourceMaterial(reading.bytes));
}

async function mayIgnoreSourceFile(folder: string, fromDeck: SourceMaterial): Promise<boolean> {
  const reading = await readFileSafely(join(folder, SOURCE_MATERIAL_FILE), { maxBytes: MAX_SOURCE_BYTES });
  if (reading.status === 'failed') {
    return isMissing(reading);
  }
  const kept = readSourceMaterial(reading.bytes);
  if (kept.status === 'refused') {
    return false;
  }
  if (kept.material.id === fromDeck.id) {
    return true;
  }
  const earlier = await readFolderStory(folder);
  return 'story' in earlier && earlier.story.source.material_sha256 === materialSha256(kept.material);
}

function resultOf(reading: SourceMaterialReading): { material: SourceMaterial } | StoryRefusal {
  return reading.status === 'valid' ? { material: reading.material } : refusal('source_unusable', reading.reason);
}

// Null when the folder has no deck, or one that was made from a brief.
async function readDeckSource(path: string): Promise<SourceMaterialReading | null> {
  const reading = await readFileSafely(path, { maxBytes: MAX_DECK_BYTES });
  if (isMissing(reading)) {
    return null;
  }
  if (reading.status === 'failed') {
    return { status: 'refused', reason: `The source cannot be read: ${DECK_FILE} is too large, or is no file that can be opened.` };
  }
  try {
    const deck = parseDeck(JSON.parse(Buffer.from(reading.bytes).toString('utf8')));
    if (deck.source.format === 'brief') {
      return null;
    }
    const made = materialFromDeck(deck);
    return made.status === 'made' ? parseSourceMaterial(made.material) : made;
  } catch (error) {
    return { status: 'refused', reason: `The source cannot be read: ${DECK_FILE} is not a deck (${firstProblem(error)}).` };
  }
}

export async function readFolderStory(folder: string): Promise<{ story: Story } | { status: 'not_proposed' } | StoryRefusal> {
  const reading = await readFileSafely(join(folder, STORY_FILE), { maxBytes: MAX_STORY_BYTES });
  if (isMissing(reading)) {
    return { status: 'not_proposed' };
  }
  if (reading.status === 'failed') {
    return refusal('story_unusable', `The story cannot be read: ${STORY_FILE} is too large, or is no file that can be opened.`);
  }
  const parsed = readStoryBytes(reading.bytes);
  return parsed.status === 'valid' ? { story: parsed.story } : refusal('story_unusable', parsed.reason);
}

export function isMissing(reading: FileReading): boolean {
  return reading.status === 'failed' && typeof reading.reason === 'object' && reading.reason.errorCode === 'ENOENT';
}
