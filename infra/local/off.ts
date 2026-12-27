// `npm run off`: ends what `npm run on` or `npm run try` started. See docs/try-on-your-mac.md.
import { runOffCommand } from './off-command.ts';
import { LOCAL_SETTINGS } from './settings.ts';

await runOffCommand(process.argv.slice(2), LOCAL_SETTINGS);
