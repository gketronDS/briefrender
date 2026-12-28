// For the tests: the real `on` command with the settings given as JSON in the first argument.
import { fileURLToPath } from 'node:url';
import { runOnCommand } from '../on-command.ts';

const [settings = '{}', ...argv] = process.argv.slice(2);
const background = [fileURLToPath(new URL('./background-for-tests.ts', import.meta.url)), settings];
await runOnCommand(argv, { ...JSON.parse(settings), background });
