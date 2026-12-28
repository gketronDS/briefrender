// `npm run on`: everything that runs on the user's own computer, with one command.
// See docs/try-on-your-mac.md.
import { runOnCommand } from './on-command.ts';
import { LOCAL_SETTINGS } from './settings.ts';

await runOnCommand(process.argv.slice(2), LOCAL_SETTINGS);
