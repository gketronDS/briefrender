// Reads the brief of an update, and replaces deck.json and plan.json together.
import { mkdir, readFile, rm } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';
import { MAX_BRIEF_BYTES, readBrief } from '../../../packages/contracts/src/brief.ts';
import type { Brief } from '../../../packages/contracts/src/brief.ts';
import type { Deck } from '../../../packages/contracts/src/deck.ts';
import type { VideoPlan } from '../../../packages/contracts/src/video-plan.ts';
import type { PictureFile } from '../../media-executor/src/brief-deck/make-deck.ts';
import { readFileSafely } from '../../media-executor/src/brief-deck/safe-file.ts';
import { findOutsideLink, outsideLinkRefusal, writeFileAtomically } from '../../media-executor/src/job-files.ts';
import { readDeckFile, readPlanFile, replacePlanFile } from './edit-files.ts';
import { fileSystemError } from './plan-files.ts';

// One plain sentence for each problem. Nothing was changed, unless `halfWritten` is true.
export interface Refusal {
  status: 'refused';
  problems: string[];
  // True when the new deck.json was written and could not be put back.
  halfWritten?: true;
}

export function refused(...problems: string[]): Refusal {
  return { status: 'refused', problems };
}

// ── Reading ──────────────────────────────────────────────────────────────────

export interface JobFiles {
  deck: Deck;
  deckText: string;
  plan: VideoPlan;
  planText: string;
}

export interface BriefFile {
  status: 'read';
  brief: Brief;
  bytes: Uint8Array;
  fileName: string;
}

export async function readBriefFile(path: string): Promise<BriefFile | Refusal> {
  const file = await readFileSafely(path, { maxBytes: MAX_BRIEF_BYTES });
  if (file.status === 'failed') {
    const { reason } = file;
    if (reason === 'too_large') {
      return refused(`The brief is larger than ${MAX_BRIEF_BYTES / 1_000_000} MB.`);
    }
    return refused(`Cannot read brief: ${path} ${reason === 'not_a_file' ? 'is not an ordinary file' : `(${reason.errorCode})`}`);
  }
  const reading = readBrief(file.bytes);
  if (reading.status === 'refused') {
    return refused(...reading.issues.map((issue) => issue.message));
  }
  return { status: 'read', brief: reading.brief, bytes: file.bytes, fileName: basename(path) };
}

// ── Writing ──────────────────────────────────────────────────────────────────

const PREVIOUS_DECK = 'deck.previous.json';
const PREVIOUS_PLAN = 'plan.previous.json';

export interface NewTexts {
  newDeckText: string;
  newPlanText: string;
  // The pictures the new deck.json names, each at a path made from its content.
  pictureFiles: PictureFile[];
}

// Both old files are kept first. Then deck.json is replaced, then plan.json. If the second fails,
// the first is put back. If the computer stops between them, no video is made from the
// pair, because the plan names another deck, and the two kept files bring it back.
// Pictures are written before both, so deck.json never names one that is not there. They replace
// no other picture, so they may stay when the update stops.
// Returns null when both were written.
export async function writeUpdate(folder: string, files: JobFiles, { newDeckText, newPlanText, pictureFiles }: NewTexts, beforePlanReplace?: () => Promise<void>): Promise<Refusal | null> {
  const outsideLink = await findOutsideLink(folder, ['deck.json', 'plan.json', PREVIOUS_DECK, PREVIOUS_PLAN, ...pictureFiles.flatMap(({ path }) => [dirname(path), path])]);
  if (outsideLink !== null) {
    return refused(outsideLinkRefusal(outsideLink, 'changed'));
  }
  const deckPath = join(folder, 'deck.json');
  const backups = [join(folder, PREVIOUS_DECK), join(folder, PREVIOUS_PLAN)] as const;
  let isDeckNew = false;
  try {
    // The plan lock keeps this program's other commands out, but not a text editor.
    if (await hasChanged(folder, files)) {
      return refused(`deck.json or plan.json in ${folder} was changed by another program during this update; run the preview again.`);
    }
    for (const { path, png } of pictureFiles) {
      await mkdir(dirname(join(folder, path)), { recursive: true });
      await writeFileAtomically(join(folder, path), png);
    }
    const earlierBackups = await Promise.all(backups.map(readIfThere));
    await writeFileAtomically(backups[0], files.deckText);
    await writeFileAtomically(backups[1], files.planText);
    await writeFileAtomically(deckPath, newDeckText);
    isDeckNew = true;
    await beforePlanReplace?.();
    const planIssue = await replacePlanFile(folder, files.planText, newPlanText);
    if (planIssue === null) {
      return null;
    }
    await writeFileAtomically(deckPath, files.deckText);
    isDeckNew = false;
    await putBack(backups[0], earlierBackups[0] ?? null);
    await putBack(backups[1], earlierBackups[1] ?? null);
    return refused(planIssue.message);
  } catch (error) {
    const fileError = fileSystemError(error);
    if (fileError === null) throw error;
    const problem = `Cannot write output: ${fileError.path ?? folder} (${fileError.code}).`;
    if (!isDeckNew) {
      return refused(problem);
    }
    const advice = `deck.json is new and plan.json is not, so they do not fit together. Copy ${PREVIOUS_DECK} over deck.json, then try again.`;
    return { ...refused(problem, advice), halfWritten: true };
  }
}

async function readIfThere(path: string): Promise<Uint8Array | null> {
  try {
    return await readFile(path);
  } catch (error) {
    if (fileSystemError(error)?.code === 'ENOENT') return null;
    throw error;
  }
}

async function putBack(path: string, content: Uint8Array | null): Promise<void> {
  await (content === null ? rm(path, { force: true }) : writeFileAtomically(path, content));
}

async function hasChanged(folder: string, files: JobFiles): Promise<boolean> {
  const deckNow = await readDeckFile(folder);
  const planNow = await readPlanFile(folder);
  return !deckNow.ok || !planNow.ok || deckNow.text !== files.deckText || planNow.text !== files.planText;
}
