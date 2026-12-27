// For the tests: the real `off` command with the settings given as JSON in the first argument.
import { runOffCommand } from '../off-command.ts';

const [settings = '{}', ...argv] = process.argv.slice(2);
await runOffCommand(argv, JSON.parse(settings));
