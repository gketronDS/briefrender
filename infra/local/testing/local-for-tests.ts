// For the tests: the real `local` command with the settings given as JSON in the first argument.
import { runLocalCommand } from '../local-command.ts';

const [settings = '{}', ...argv] = process.argv.slice(2);
await runLocalCommand(argv, JSON.parse(settings));
