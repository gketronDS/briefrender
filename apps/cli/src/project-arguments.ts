// The arguments of the `project` commands. In a file of its own, because the usage text needs
// these lines and must not load the database driver.
import { parseArgs } from 'node:util';

export const PROJECT_USAGE_LINES = [
  'Usage: npm run cli -- project migrate',
  'Usage: npm run cli -- project create <folder> [--name <text>] [--original <deck.pptx>]',
  'Usage: npm run cli -- project open <project-id> --out <folder> [--version <n>]',
  'Usage: npm run cli -- project save <folder> [--original <deck.pptx>]',
  'Usage: npm run cli -- project status <folder>',
  'Usage: npm run cli -- project list [<project-id>]',
];

export type ProjectArguments =
  | { command: 'migrate' }
  | { command: 'create'; folder: string; name: string | null; originalPath: string | null }
  | { command: 'open'; projectId: string; folder: string; versionNumber: number | undefined }
  | { command: 'save'; folder: string; originalPath: string | null }
  | { command: 'status'; folder: string }
  | { command: 'list'; projectId: string | null };

const VERSION_NUMBER = /^[1-9]\d{0,9}$/;

interface Words {
  // What stands alone, such as the folder.
  alone: string[];
  options: Record<string, string | undefined>;
}

// argv is what follows 'project'. Null for bad usage, a blank word included.
export function parseProjectArguments(argv: string[]): ProjectArguments | null {
  const [command, ...rest] = argv;
  switch (command) {
    case 'migrate': {
      const words = readWords(rest, 0, []);
      return words === null ? null : { command };
    }
    case 'create': {
      const words = readWords(rest, 1, ['name', 'original']);
      return words === null ? null : { command, folder: words.alone[0], name: words.options.name ?? null, originalPath: words.options.original ?? null };
    }
    case 'open':
      return readOpen(readWords(rest, 1, ['out', 'version']));
    case 'save': {
      const words = readWords(rest, 1, ['original']);
      return words === null ? null : { command, folder: words.alone[0], originalPath: words.options.original ?? null };
    }
    case 'status': {
      const words = readWords(rest, 1, []);
      return words === null ? null : { command, folder: words.alone[0] };
    }
    case 'list': {
      const words = readWords(rest, rest.length === 0 ? 0 : 1, []);
      return words === null ? null : { command, projectId: words.alone[0] ?? null };
    }
    default:
      return null;
  }
}

function readOpen(words: Words | null): ProjectArguments | null {
  if (words === null || words.options.out === undefined) {
    return null;
  }
  const { out, version } = words.options;
  if (version !== undefined && !VERSION_NUMBER.test(version)) {
    return null;
  }
  return { command: 'open', projectId: words.alone[0], folder: out, versionNumber: version === undefined ? undefined : Number(version) };
}

function readWords(argv: string[], aloneCount: number, optionNames: string[]): Words | null {
  try {
    const options = Object.fromEntries(optionNames.map((name) => [name, { type: 'string' as const }]));
    const parsed = parseArgs({ args: argv, allowPositionals: true, options });
    const values = parsed.values as Words['options'];
    const isBlank = [...parsed.positionals, ...Object.values(values)].some((word) => word?.trim() === '');
    return isBlank || parsed.positionals.length !== aloneCount ? null : { alone: parsed.positionals, options: { ...values } };
  } catch {
    // An unknown option, or one without its value.
    return null;
  }
}
