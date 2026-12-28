// The `script` command: starts the script editor, a page about one job folder, on this computer
// only, and keeps it going until Ctrl-C. The page is in apps/script-editor; see
// docs/script-editor.md.
import { parseArgs } from 'node:util';
import { codeVersion } from '../../orchestrator/gateway/code-version.ts';
import { startScriptServer } from '../../script-editor/server.ts';
import type { CliIo } from './cli.ts';
import type { InterruptSignal, PlanEnvironment } from './plan-command.ts';

export const SCRIPT_USAGE_LINE = 'Usage: npm run cli -- script <folder> [--port <n>]';

const EXIT_FAILED = 1;
const EXIT_USAGE = 2;

// Always the same, so that the address can be kept in a tab.
const DEFAULT_PORT = 4180;
const HIGHEST_PORT = 65_535;

interface ScriptArguments {
  folder: string;
  port: number;
}

// Null for what is no port. 0 means any free one.
export function readPort(text: string): number | null {
  const port = Number(text);
  return /^\d{1,5}$/.test(text) && port <= HIGHEST_PORT ? port : null;
}

// argv is what follows 'script'. Null for bad usage.
export function parseScriptArguments(argv: string[]): ScriptArguments | null {
  let parsed;
  try {
    parsed = parseArgs({ args: argv, allowPositionals: true, options: { port: { type: 'string' } } });
  } catch {
    return null;
  }
  const folder = parsed.positionals[0] ?? '';
  const port = readPort(parsed.values.port ?? String(DEFAULT_PORT));
  if (parsed.positionals.length !== 1 || folder.trim() === '' || port === null) {
    return null;
  }
  return { folder, port };
}

export function firstSignal(onInterrupt: PlanEnvironment['onInterrupt']): { heard: Promise<InterruptSignal>; stopListening: () => void } {
  let stopListening = () => {};
  const heard = new Promise<InterruptSignal>((resolve) => {
    stopListening = onInterrupt?.(resolve) ?? stopListening;
  });
  return { heard, stopListening };
}

export async function runScriptCommand(argv: string[], io: CliIo, environment: PlanEnvironment): Promise<number> {
  const args = parseScriptArguments(argv);
  if (args === null) {
    io.stderr.write(`${SCRIPT_USAGE_LINE}\n`);
    return EXIT_USAGE;
  }
  // Asked for now: the files may change while the page is open, but not the code that runs.
  void codeVersion();
  const started = await startScriptServer({
    ...args,
    // As for the voice command: its paid part gets its own key and nothing else of the environment.
    voice: { elevenLabsApiKey: environment.env.ELEVENLABS_API_KEY, fetch: environment.fetch },
    terminal: io,
    // Without onInterrupt: when Ctrl-C ends the editor, what a run cost is still recorded.
    tracking: { env: environment.env, traceExporter: environment.traceExporter },
    hasSay: process.platform === 'darwin',
  });
  if (started.status === 'failed') {
    io.stderr.write(started.messages.map((message) => `${message}\n`).join(''));
    return EXIT_FAILED;
  }

  // Listened for until everything has ended. A voice run then leaves its lock alone and finishes
  // its cost record, because it is not the only one that listens (voice-lock.ts).
  const { heard, stopListening } = firstSignal(environment.onInterrupt);
  try {
    io.stdout.write(`Script editor: open ${started.server.address} in your browser. Press Ctrl-C here to end it.\n`);
    const signal = await heard;
    io.stdout.write('Ending the script editor; work that has begun is finished first.\n');
    // 0 for an ordinary end: Ctrl-C is how this command is meant to end.
    return await started.server.close(signal);
  } finally {
    stopListening();
  }
}
