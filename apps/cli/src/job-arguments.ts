// The arguments of the `job` commands. In a file of its own, because the usage text needs these
// lines and must not load the database driver.
import { readWords } from './project-arguments.ts';

export const JOB_USAGE_LINES = [
  'Usage: npm run cli -- job work',
  'Usage: npm run cli -- job plan <project-id> [--confirm-cost <code> | --stand-in]',
  'Usage: npm run cli -- job status <project-id>',
  'Usage: npm run cli -- job follow <project-id>',
  'Usage: npm run cli -- job stop <project-id>',
  'Usage: npm run cli -- job resume <project-id> [--confirm-cost <code>]',
];

export type JobArguments =
  | { command: 'work' }
  | { command: 'plan'; projectId: string; how: PlanChoice }
  | { command: 'status' | 'follow' | 'stop'; projectId: string }
  | { command: 'resume'; projectId: string; code: string | null };

export type PlanChoice = { kind: 'price' } | { kind: 'stand-in' } | { kind: 'paid'; code: string };

// argv is what follows 'job'. Null for bad usage.
export function parseJobArguments(argv: string[]): JobArguments | null {
  const [command, ...rest] = argv;
  switch (command) {
    case 'work':
      return rest.length === 0 ? { command } : null;
    case 'plan':
      return readPlan(rest);
    case 'status':
    case 'follow':
    case 'stop': {
      const words = readWords(rest, 1, []);
      return words === null ? null : { command, projectId: words.alone[0] };
    }
    case 'resume': {
      const words = readWords(rest, 1, ['confirm-cost']);
      return words === null ? null : { command, projectId: words.alone[0], code: words.options['confirm-cost'] ?? null };
    }
    default:
      return null;
  }
}

function readPlan(argv: string[]): JobArguments | null {
  const words = readWords(argv, 1, ['confirm-cost'], ['stand-in']);
  if (words === null) {
    return null;
  }
  const projectId = words.alone[0];
  const code = words.options['confirm-cost'];
  const isPractice = words.flags.includes('stand-in');
  if (code === undefined) {
    return { command: 'plan', projectId, how: { kind: isPractice ? 'stand-in' : 'price' } };
  }
  return isPractice ? null : { command: 'plan', projectId, how: { kind: 'paid', code } };
}
