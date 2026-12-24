// The command-line entry point: it only connects runCli to the real process.
import { runCli } from './cli.ts';

process.exitCode = await runCli(process.argv.slice(2), { stdout: process.stdout, stderr: process.stderr });
