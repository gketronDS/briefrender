// The command-line entry point: it only connects runCli to the real process.
import { runCli } from './cli.ts';

// The only place the real environment and the real fetch enter the program: the plan
// command reads ANTHROPIC_API_KEY (and refuses tracing variables) from `env`.
const io = { stdout: process.stdout, stderr: process.stderr };
const planEnvironment = { env: process.env, fetch: globalThis.fetch };
process.exitCode = await runCli(process.argv.slice(2), io, planEnvironment);
