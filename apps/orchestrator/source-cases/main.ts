// The entry point of `npm run cases`: it only connects the command to the real process.
import { runCasesCommand } from './cases-command.ts';

process.exitCode = await runCasesCommand(process.argv.slice(2), { stdout: process.stdout, stderr: process.stderr });
