// `npm run try`: keeps the script editor running at the newest commit of a branch.
// See docs/try-on-your-mac.md.
import { fileURLToPath } from 'node:url';
import { npmInstallCommand } from './install.ts';
import { runTryCommand } from './try-command.ts';

// Written here and nowhere else. `origin` is not used, because it could point to another place.
const REPOSITORY_ADDRESS = 'https://github.com/gketronDS/briefrender.git';
const LOOK_EVERY_MS = 10_000;

await runTryCommand(process.argv.slice(2), {
  checkoutRoot: fileURLToPath(new URL('../../', import.meta.url)),
  address: REPOSITORY_ADDRESS,
  intervalMs: LOOK_EVERY_MS,
  installCommand: npmInstallCommand(process.env),
});
