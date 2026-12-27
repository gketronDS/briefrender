// What the commands `try` and `local` run with.
import { fileURLToPath } from 'node:url';
import { npmInstallCommand } from './install.ts';
import type { TrySettings } from './try-command.ts';

// Written here and nowhere else. `origin` is not used, because it could point to another place.
const REPOSITORY_ADDRESS = 'https://github.com/gketronDS/briefrender.git';
const LOOK_EVERY_MS = 10_000;

export const TRY_SETTINGS: TrySettings = {
  checkoutRoot: fileURLToPath(new URL('../../', import.meta.url)),
  address: REPOSITORY_ADDRESS,
  intervalMs: LOOK_EVERY_MS,
  installCommand: npmInstallCommand(process.env),
};
