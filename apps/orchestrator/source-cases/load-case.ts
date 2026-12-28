// Reads one case folder (case.json and its sources folder) and says how far the case has come:
//
//   invalid    the file cannot be used, and every problem is named
//   draft      usable as a draft, but the owner has not approved it as it is now
//   runnable   approved, every source is here, and every quote was found by code or by a person
//
// Only a runnable case may be a benchmark.
import { readFile, readdir, realpath } from 'node:fs/promises';
import { basename, join, relative, sep } from 'node:path';
import type * as z from 'zod';
import { approvalState, contentSha256, openDecisions } from './approval.ts';
import { SourceCaseSchema } from './case-schema.ts';
import type { Source, SourceCase } from './case-schema.ts';
import { checkEvidence } from './check-evidence.ts';
import type { EvidenceCheck, SourceCheck } from './check-evidence.ts';

export const CASE_FILE_NAME = 'case.json';
export const SOURCES_FOLDER_NAME = 'sources';

export type CaseReport =
  | { status: 'invalid'; problems: string[] }
  | {
      status: 'draft' | 'runnable';
      sourceCase: SourceCase;
      contentSha256: string;
      evidence: EvidenceCheck[];
      // What stands between a draft and a runnable case. Empty for a runnable one.
      stillNeeded: string[];
    };

export async function loadCase(folder: string): Promise<CaseReport> {
  let raw: unknown;
  try {
    raw = JSON.parse(await readFile(join(folder, CASE_FILE_NAME), 'utf8'));
  } catch (error) {
    const reason = error instanceof SyntaxError ? 'is not valid JSON' : 'cannot be read';
    return { status: 'invalid', problems: [`${CASE_FILE_NAME} ${reason}`] };
  }
  const parsed = SourceCaseSchema.safeParse(raw);
  if (!parsed.success) {
    return { status: 'invalid', problems: parsed.error.issues.map(issueText) };
  }

  const sourceCase = parsed.data;
  const { sources, evidence } = await checkEvidence(sourceCase, (source) => readSourceFile(folder, source));
  const problems = [
    ...(basename(folder) === sourceCase.id ? [] : [`the folder must be called ${sourceCase.id}, like the case`]),
    ...(await unlistedFiles(folder, sourceCase)),
    ...sources.flatMap((check) => (check.problem === null ? [] : [check.problem])),
    ...evidence.filter((check) => check.result === 'not_found').map((check) => `the evidence of "${check.ownerId}" in "${check.sourceId}": ${check.reason}`),
  ];
  if (problems.length > 0) {
    return { status: 'invalid', problems };
  }

  const stillNeeded = neededForRunning(sourceCase, sources, evidence);
  const status = stillNeeded.length === 0 ? 'runnable' : 'draft';
  return { status, sourceCase, contentSha256: contentSha256(sourceCase), evidence, stillNeeded };
}

function neededForRunning(sourceCase: SourceCase, sources: SourceCheck[], evidence: EvidenceCheck[]): string[] {
  const before = [
    ...sources.filter((source) => !source.isHere).map((source) => `the file of the source "${source.sourceId}", which is not here`),
    ...evidence.filter((check) => check.result === 'needs_person').map((check) => `a person to look up the evidence of "${check.ownerId}": ${check.reason}`),
    ...openDecisions(sourceCase).map((id) => `the owner's answer to "${id}"`),
  ];
  const state = approvalState(sourceCase);
  if (state === 'approved') {
    return before;
  }
  return [...before, state === 'draft' ? "the owner's approval" : "the owner's approval of what changed since the last one"];
}

function issueText(issue: z.core.$ZodIssue): string {
  const place = issue.path.length === 0 ? 'the case' : issue.path.join('.');
  return `${place}: ${issue.message}`;
}

// Material that the case does not name would slip into a run without anybody's approval.
async function unlistedFiles(folder: string, sourceCase: SourceCase): Promise<string[]> {
  const listed = new Set(sourceCase.input.sources.map((source) => source.path));
  let entries;
  try {
    entries = await readdir(join(folder, SOURCES_FOLDER_NAME), { recursive: true, withFileTypes: true });
  } catch {
    // Without the folder, each missing file is reported by its own name.
    return [];
  }
  const paths = entries
    // macOS adds .DS_Store to any folder that somebody opened.
    .filter((entry) => !entry.isDirectory() && entry.name !== '.DS_Store')
    .map((entry) => relative(join(folder, SOURCES_FOLDER_NAME), join(entry.parentPath, entry.name)).split(sep).join('/'));
  return paths.filter((path) => !listed.has(path)).map((path) => `${path} is in the sources folder but not in the case`);
}

// Null when the file is not there. A link that leads out of the case's folder counts as absent,
// so a case can never pull in a file from somewhere else on the computer.
async function readSourceFile(folder: string, source: Source): Promise<Uint8Array | null> {
  try {
    // Not realpath(join(…)): the sources folder may itself be a link to somewhere else.
    const sourcesFolder = join(await realpath(folder), SOURCES_FOLDER_NAME);
    const path = await realpath(join(sourcesFolder, source.path));
    return path.startsWith(sourcesFolder + sep) ? await readFile(path) : null;
  } catch {
    return null;
  }
}
