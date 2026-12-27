// Reads the words after `collect`. Each mistake has a typed code and one plain sentence.
import { parseArgs } from 'node:util';
import { quoted } from '../../../packages/contracts/src/printable-text.ts';
import { MAX_PULL_REQUESTS, OwnerNameSchema, PullRequestNumberSchema, RepositoryNameSchema } from '../../../packages/contracts/src/repository-evidence.ts';
import type { RepositoryName } from '../../../packages/contracts/src/repository-evidence.ts';
import { NEWEST_COUNT } from '../../orchestrator/sources/github/collect-evidence.ts';
import type { EvidenceRequest } from '../../orchestrator/sources/github/collect-evidence.ts';

export const COLLECT_USAGE_LINE =
  'Usage: npm run cli -- collect github <owner>/<repo> --out <folder> [--since <date>] [--until <date>] [--pulls <n,n,...>] [--sizes]';

export interface CollectArguments {
  repository: RepositoryName;
  folder: string;
  selection: EvidenceRequest['selection'];
  sizes: boolean;
}

export type CollectArgumentCode =
  | 'usage'
  | 'unknown_source'
  | 'invalid_repository'
  | 'invalid_date'
  | 'window_reversed'
  | 'invalid_pulls'
  | 'too_many_pulls'
  | 'conflicting_options';

export interface ArgumentRefusal {
  code: CollectArgumentCode;
  message: string;
}

function refuse(code: CollectArgumentCode, message: string): { refusal: ArgumentRefusal } {
  return { refusal: { code, message } };
}

function splitWords(argv: string[]) {
  try {
    return parseArgs({
      args: argv,
      allowPositionals: true,
      options: {
        out: { type: 'string' },
        since: { type: 'string' },
        until: { type: 'string' },
        pulls: { type: 'string' },
        sizes: { type: 'boolean' },
      },
    });
  } catch {
    // parseArgs throws on an unknown option or a missing option value.
    return null;
  }
}

export function parseRepository(text: string): RepositoryName | null {
  const [owner, name, ...rest] = text.split('/');
  const isValid = rest.length === 0 && OwnerNameSchema.safeParse(owner).success && RepositoryNameSchema.safeParse(name).success;
  return isValid && owner !== undefined && name !== undefined ? { owner, name } : null;
}

// A day such as 2026-03-01, at the given UTC time of day, as an ISO time; null if there is no
// such day. Date turns 30 February into 2 March, so the day is compared with what was typed.
function parseDay(day: string, timeOfDay: string): string | null {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) {
    return null;
  }
  const date = new Date(`${day}T${timeOfDay}Z`);
  const isRealDay = !Number.isNaN(date.getTime()) && date.toISOString().startsWith(day);
  return isRealDay ? date.toISOString() : null;
}

function parsePullNumbers(list: string): number[] | null {
  const numbers = new Set<number>();
  for (const part of list.split(',')) {
    const number = /^[1-9]\d{0,8}$/.test(part) ? Number(part) : null;
    if (!PullRequestNumberSchema.safeParse(number).success || number === null) {
      return null;
    }
    numbers.add(number);
  }
  return [...numbers];
}

function parseSelection(values: { since?: string; until?: string; pulls?: string }): { selection: CollectArguments['selection'] } | { refusal: ArgumentRefusal } {
  if (values.pulls !== undefined) {
    if (values.since !== undefined || values.until !== undefined) {
      return refuse('conflicting_options', '--pulls names the pull requests itself, so it cannot be used with --since or --until.');
    }
    const numbers = parsePullNumbers(values.pulls);
    if (numbers === null) {
      return refuse('invalid_pulls', `--pulls ${quoted(values.pulls)} is not a list of pull request numbers; write whole numbers with commas, such as 12,15.`);
    }
    if (numbers.length > MAX_PULL_REQUESTS) {
      return refuse('too_many_pulls', `--pulls names ${numbers.length} pull requests; at most ${MAX_PULL_REQUESTS} can be collected at once.`);
    }
    return { selection: { kind: 'numbers', numbers } };
  }

  if (values.since === undefined && values.until === undefined) {
    return { selection: { kind: 'newest', count: NEWEST_COUNT } };
  }

  const since = values.since === undefined ? null : parseDay(values.since, '00:00:00.000');
  if (values.since !== undefined && since === null) {
    return refuse('invalid_date', `--since ${quoted(values.since)} is not a date; write it as 2026-03-01.`);
  }
  // The last day is inside the window, so it counts to its end.
  const until = values.until === undefined ? null : parseDay(values.until, '23:59:59.999');
  if (values.until !== undefined && until === null) {
    return refuse('invalid_date', `--until ${quoted(values.until)} is not a date; write it as 2026-03-31.`);
  }
  if (since !== null && until !== null && since > until) {
    return refuse('window_reversed', 'The --since date is after the --until date.');
  }
  return { selection: { kind: 'window', since, until } };
}

// argv is what follows 'collect'. The first word names the kind of source, so that others can
// be added later.
export function parseCollectArguments(argv: string[]): { args: CollectArguments } | { refusal: ArgumentRefusal } {
  const words = splitWords(argv);
  const [source, repositoryText, ...extraWords] = words?.positionals ?? [];
  if (words === null || source === undefined) {
    return refuse('usage', COLLECT_USAGE_LINE);
  }
  if (source !== 'github') {
    return refuse('unknown_source', `The only source that can be collected from is github, not ${quoted(source)}.`);
  }
  const folder = words.values.out;
  // A blank --out (often an unset shell variable) would otherwise mean the current folder.
  if (repositoryText === undefined || extraWords.length > 0 || folder === undefined || folder.trim() === '') {
    return refuse('usage', COLLECT_USAGE_LINE);
  }
  const repository = parseRepository(repositoryText);
  if (repository === null) {
    return refuse('invalid_repository', `${quoted(repositoryText)} is not a GitHub repository name; write it as <owner>/<repo>.`);
  }
  const parsed = parseSelection(words.values);
  if ('refusal' in parsed) {
    return parsed;
  }
  return { args: { repository, folder, selection: parsed.selection, sizes: words.values.sizes === true } };
}
