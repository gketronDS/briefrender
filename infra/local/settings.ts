// What `npm run on` and `npm run off` run with.
import { homedir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { TRY_SETTINGS } from '../try-loop/settings.ts';
import type { TrySettings } from '../try-loop/try-command.ts';
import { LOCAL_DATABASE_URL, LOCAL_SERVICES, POSTGRES } from './services.ts';
import type { DatabaseSettings } from './database-tables.ts';
import type { ServiceSettings } from './start-services.ts';

export interface LocalSettings extends TrySettings, ServiceSettings {
  // The program that runs the loop in the background, and what Node needs before the request.
  background: string[];
  logPath: string;
  database: DatabaseSettings;
  // The pictures of saved projects.
  objectsFolder: string;
  // How long `on` waits for the page, then for the services, before it returns the prompt.
  pageWaitMs: number;
  servicesWaitMs: number;
  // How long Docker may take to start a service when `on` is typed again and starts it itself.
  startLimitMs: number;
  // How long `off` waits for the loop.
  endWaitMs: number;
}

export const LOCAL_SETTINGS: LocalSettings = {
  ...TRY_SETTINGS,
  services: LOCAL_SERVICES,
  platform: process.platform,
  times: { lookEveryMs: 2_000, sayEveryMs: 60_000, dockerLimitMs: 3 * 60_000, answerLimitMs: 90_000 },
  background: [fileURLToPath(new URL('./background.ts', import.meta.url))],
  logPath: join(homedir(), 'briefrender.log'),
  // Longer than the 30 seconds after which the command itself gives up on the database.
  database: { service: POSTGRES, url: LOCAL_DATABASE_URL, limitMs: 40_000 },
  objectsFolder: join(homedir(), 'briefrender-objects'),
  pageWaitMs: 3 * 60_000,
  servicesWaitMs: 90_000,
  startLimitMs: 3 * 60_000,
  endWaitMs: 5 * 60_000,
};
