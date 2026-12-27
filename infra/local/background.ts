// Started by `npm run on`, not by hand: the loop in the background.
import { runInBackground } from './background-loop.ts';
import { LOCAL_SETTINGS } from './settings.ts';

await runInBackground(process.argv[2] ?? '', LOCAL_SETTINGS);
