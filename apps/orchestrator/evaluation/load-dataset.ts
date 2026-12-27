// Reads a dataset: a folder with dataset.json (the manifest) and one <case id>.json per case.
// Either every case is valid and all are returned, or nothing is and every problem is named.
import { readdir, realpath } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import * as z from 'zod';
import { MAX_BRIEF_BYTES } from '../../../packages/contracts/src/brief.ts';
import { findInexactNumbers } from '../../../packages/contracts/src/exact-numbers.ts';
import { LONG_TEXT, printableLine, printableSentence, quoted } from '../../../packages/contracts/src/printable-text.ts';
import { fileErrorCode, readFileSafely } from '../../media-executor/src/brief-deck/safe-file.ts';
import { DatasetManifestSchema, EvaluationCaseSchema } from './case-schema.ts';
import type { DatasetManifest, EvaluationCase } from './case-schema.ts';

export const MANIFEST_FILE_NAME = 'dataset.json';
const MAX_MANIFEST_BYTES = 100_000;
// A brief at its largest, and room for the rest of the case.
export const MAX_CASE_BYTES = MAX_BRIEF_BYTES + 100_000;
const MAX_PROBLEMS_PER_FILE = 5;

// The datasets that belong to this repository, one folder each.
export const DATASETS_FOLDER = join(import.meta.dirname, 'datasets');

export interface Dataset {
  manifest: DatasetManifest;
  // In the order of the manifest.
  cases: EvaluationCase[];
}

export type DatasetLoading = { status: 'loaded'; dataset: Dataset } | { status: 'refused'; problems: string[] };

// The cases that this file has read from the repository's own datasets. What is there has been
// reviewed and is public anyway; a folder of somebody's own may hold anything.
const repositoryCases = new WeakSet<EvaluationCase>();

// False for a copy too: its text may have been changed.
export function isRepositoryCase(evaluationCase: EvaluationCase): boolean {
  return repositoryCases.has(evaluationCase);
}

type JsonFile<T> = { status: 'valid'; value: T } | { status: 'refused'; problems: string[] };

export async function loadDataset(givenFolder: string): Promise<DatasetLoading> {
  // Links are followed first, so that the folder that is judged is the folder that is read.
  const folder = await resolvedFolder(givenFolder);
  const belongsToRepository = dirname(folder) === (await resolvedFolder(DATASETS_FOLDER));

  const manifestFile = await readJsonFile(folder, MANIFEST_FILE_NAME, DatasetManifestSchema, MAX_MANIFEST_BYTES);
  if (manifestFile.status === 'refused') {
    return manifestFile;
  }
  const manifest = manifestFile.value;

  const cases: EvaluationCase[] = [];
  const problems = await unlistedFileProblems(folder, manifest);
  for (const caseId of manifest.case_ids) {
    const fileName = `${caseId}.json`;
    const caseFile = await readJsonFile(folder, fileName, EvaluationCaseSchema, MAX_CASE_BYTES);
    if (caseFile.status === 'refused') {
      problems.push(...caseFile.problems);
    } else if (caseFile.value.id !== caseId) {
      problems.push(`${fileName} is not a valid case: its id is ${quoted(caseFile.value.id)}, and it must be the file's name.`);
    } else {
      cases.push(caseFile.value);
      // Frozen, so that a case still says what was checked when somebody uses it later.
      deepFreeze(caseFile.value);
      if (belongsToRepository) {
        repositoryCases.add(caseFile.value);
      }
    }
  }
  problems.push(...familyProblems(cases));
  return problems.length > 0 ? { status: 'refused', problems } : { status: 'loaded', dataset: { manifest, cases } };
}

// A folder that cannot be resolved cannot be read either, and reading it says why.
async function resolvedFolder(folder: string): Promise<string> {
  try {
    return await realpath(folder);
  } catch {
    return folder;
  }
}

function deepFreeze(value: unknown): void {
  if (typeof value === 'object' && value !== null) {
    Object.freeze(value);
    Object.values(value).forEach(deepFreeze);
  }
}

async function readJsonFile<T>(folder: string, fileName: string, schema: z.ZodType<T>, maxBytes: number): Promise<JsonFile<T>> {
  const path = join(folder, fileName);
  const shownPath = printableLine(path, LONG_TEXT);
  const reading = await readFileSafely(path, { maxBytes, refuseSymlink: true });
  if (reading.status === 'failed') {
    const { reason } = reading;
    if (reason === 'too_large') {
      return refused(`${shownPath} is larger than ${maxBytes} bytes.`);
    }
    return refused(reason === 'not_a_file' ? `${shownPath} is not an ordinary file.` : `Cannot read ${shownPath} (${reason.errorCode}).`);
  }

  let jsonText: string;
  let raw: unknown;
  try {
    jsonText = new TextDecoder('utf-8', { fatal: true }).decode(reading.bytes);
    raw = JSON.parse(jsonText);
  } catch {
    return refused(`${shownPath} is not valid JSON text in UTF-8.`);
  }
  const parsed = schema.safeParse(raw);
  if (!parsed.success) {
    const issues = parsed.error.issues.slice(0, MAX_PROBLEMS_PER_FILE);
    return { status: 'refused', problems: issues.map((issue) => `${shownPath} is not valid at ${issueText(issue)}.`) };
  }
  // Only the text shows that a number changed when it was read (see exact-numbers.ts).
  const inexact = findInexactNumbers(jsonText)[0];
  if (inexact !== undefined) {
    return refused(`${shownPath}: the number ${printableLine(inexact.written)} cannot be kept exactly; round it or write it as text.`);
  }
  return { status: 'valid', value: parsed.data };
}

function refused(problem: string): { status: 'refused'; problems: string[] } {
  return { status: 'refused', problems: [problem] };
}

function issueText(issue: z.core.$ZodIssue): string {
  const place = issue.path.length === 0 ? 'its top level' : printableLine(issue.path.join('.'));
  if (issue.code === 'unrecognized_keys') {
    return `${place}: unknown field ${quoted(issue.keys[0] ?? '')}`;
  }
  // The message may already hold quoted text, whose quotes must stay as they are.
  const message = printableSentence(issue.message);
  return `${place}: ${message.endsWith('.') ? message.slice(0, -1) : message}`;
}

// A case file that nobody listed would otherwise never run, and nobody would notice.
async function unlistedFileProblems(folder: string, manifest: DatasetManifest): Promise<string[]> {
  let fileNames: string[];
  try {
    fileNames = await readdir(folder);
  } catch (error) {
    return [`Cannot list ${printableLine(folder, LONG_TEXT)} (${fileErrorCode(error) ?? 'unknown error'}).`];
  }
  const expectedNames = new Set([MANIFEST_FILE_NAME, ...manifest.case_ids.map((caseId) => `${caseId}.json`)]);
  const unlisted = fileNames.filter((fileName) => fileName.endsWith('.json') && !expectedNames.has(fileName)).sort();
  return unlisted.slice(0, MAX_PROBLEMS_PER_FILE).map((fileName) => `${quoted(fileName)} is in the folder but not in ${MANIFEST_FILE_NAME}.`);
}

// Tuning on one case of a family and then testing on its sibling would flatter the result.
function familyProblems(cases: EvaluationCase[]): string[] {
  const splitByFamily = new Map<string, string>();
  const dividedFamilies = new Set<string>();
  for (const { family, split } of cases) {
    const firstSplit = splitByFamily.get(family) ?? split;
    splitByFamily.set(family, firstSplit);
    if (firstSplit !== split) {
      dividedFamilies.add(family);
    }
  }
  return [...dividedFamilies].map((family) => `The family ${quoted(family)} has cases in two splits; keep it in one.`);
}
