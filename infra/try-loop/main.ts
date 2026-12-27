// `npm run try`: keeps the page running at the newest commit of a branch.
// See docs/try-on-your-mac.md.
import { TRY_SETTINGS } from './settings.ts';
import { runTryCommand } from './try-command.ts';

await runTryCommand(process.argv.slice(2), TRY_SETTINGS);
