// `npm run local`: everything that runs on the user's own computer, with one command.
// See docs/try-on-your-mac.md.
import { TRY_SETTINGS } from '../try-loop/settings.ts';
import { runLocalCommand } from './local-command.ts';
import { LOCAL_SERVICES } from './services.ts';

await runLocalCommand(process.argv.slice(2), {
  ...TRY_SETTINGS,
  services: LOCAL_SERVICES,
  platform: process.platform,
  times: { lookEveryMs: 2_000, sayEveryMs: 60_000, dockerLimitMs: 3 * 60_000, answerLimitMs: 90_000 },
});
