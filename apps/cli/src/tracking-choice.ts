// The one place where a person turns tracking off: a small settings file in their own
// configuration folder. `npm run cli -- tracking off` writes it and `plan` reads it.
//
// readTrackingChoice is the only function that decides. A setting for a whole workspace or
// account would be looked up there too.
import { lstat, mkdir, stat } from 'node:fs/promises';
import { dirname, isAbsolute, join } from 'node:path';
import { z } from 'zod';
import { LONG_TEXT, printableLine } from '../../../packages/contracts/src/printable-text.ts';
import { readFileSafely } from '../../media-executor/src/brief-deck/safe-file.ts';
import { writeFileAtomically } from '../../media-executor/src/job-files.ts';
import type { TrackingChoice } from '../../orchestrator/gateway/langfuse-setup.ts';
import { fileSystemError } from './plan-files.ts';

type Environment = Readonly<Record<string, string | undefined>>;
export type TrackingWord = 'on' | 'off';

// Far more than a few settings need.
export const MAX_SETTINGS_BYTES = 10_000;
const PRIVATE_FILE = 0o600;
const PRIVATE_FOLDER = 0o700;

type SettingsFields = Record<string, unknown>;
const SettingsSchema = z.record(z.string(), z.unknown());
const TrackingSchema = z.enum(['on', 'off']).optional();

export type SettingsReading =
  // `tracking` is undefined when nothing was chosen yet.
  | { kind: 'read'; tracking: TrackingWord | undefined; fields: SettingsFields }
  // `fields` holds what can still be kept when the file is written again.
  | { kind: 'unusable'; message: string; fields: SettingsFields };

// ── Where the choice is ──────────────────────────────────────────────────────

// Null when the environment names no home folder. A path that is not absolute is ignored: it
// would mean another file in every folder the command is started from.
export function settingsPath(env: Environment): string | null {
  const configFolder = env.XDG_CONFIG_HOME ?? '';
  if (isAbsolute(configFolder)) {
    return join(configFolder, 'briefrender', 'settings.json');
  }
  const home = env.HOME ?? '';
  return isAbsolute(home) ? join(home, '.config', 'briefrender', 'settings.json') : null;
}

export type SettingsPlace = { kind: 'found'; path: string } | { kind: 'no-home'; problem: string };

// Where the settings are, or why there is no place for them. A home folder that does not exist,
// such as one on a disk that is not connected, may hold a choice that cannot be seen now.
export async function findSettings(env: Environment): Promise<SettingsPlace> {
  const path = settingsPath(env);
  if (path === null) {
    return { kind: 'no-home', problem: 'neither HOME nor XDG_CONFIG_HOME names a folder by its full path. Set HOME and run again.' };
  }
  const isInHome = !isAbsolute(env.XDG_CONFIG_HOME ?? '');
  const home = env.HOME ?? '';
  // A broken link is left to readSettings, which names it as the problem.
  if (isInHome && (await isMissing(home)) && !(await isBehindBrokenLink(home))) {
    const folder = printableLine(home, LONG_TEXT);
    return { kind: 'no-home', problem: `HOME names a folder that does not exist (${folder}). Connect it, or set HOME to another folder, and run again.` };
  }
  return { kind: 'found', path };
}

async function isMissing(path: string): Promise<boolean> {
  try {
    await stat(path);
    return false;
  } catch (error) {
    // Any other problem, such as no permission, is met again when the file is read.
    return fileSystemError(error)?.code === 'ENOENT';
  }
}

// ── Reading ──────────────────────────────────────────────────────────────────

const NOT_TRUE_SPELLINGS: readonly string[] = ['', 'off', '0', 'false', 'no'];

// DO_NOT_TRACK is shared by many programs and is normally 1. Any value that does not clearly
// say "no" counts as an opt-out.
export function doNotTrackIsSet(env: Environment): boolean {
  const value = (env.DO_NOT_TRACK ?? '').trim().toLowerCase();
  return !NOT_TRUE_SPELLINGS.includes(value);
}

// On a hosted service this file would decide for every customer at once, so there an account
// setting must replace it.
export async function readTrackingChoice(env: Environment): Promise<TrackingChoice> {
  if (doNotTrackIsSet(env)) {
    return { kind: 'off' };
  }
  const place = await findSettings(env);
  if (place.kind === 'no-home') {
    return { kind: 'no-home', message: `Cannot tell whether you turned tracking off: ${place.problem}` };
  }
  const settings = await readSettings(place.path);
  if (settings.kind === 'unusable') {
    return { kind: 'unreadable', message: settings.message };
  }
  return { kind: settings.tracking ?? 'on' };
}

// A missing file is an ordinary answer. Every other failure is 'unusable': the person may have
// turned tracking off in a file that cannot be read now.
export async function readSettings(path: string): Promise<SettingsReading> {
  const reading = await readFileSafely(path, { maxBytes: MAX_SETTINGS_BYTES });
  if (reading.status === 'failed') {
    if (reading.reason === 'not_a_file') return unusable(path, 'is not an ordinary file');
    if (reading.reason === 'too_large') return unusable(path, `is larger than ${MAX_SETTINGS_BYTES / 1_000} KB`);
    const { errorCode } = reading.reason;
    if (errorCode !== 'ENOENT') return unusable(path, `cannot be read (${errorCode})`);
    if (await isBehindBrokenLink(path)) return unusable(path, 'cannot be read, because of a link that leads nowhere');
    return { kind: 'read', tracking: undefined, fields: {} };
  }

  const fields = parseFields(reading.bytes);
  if (fields === null) {
    return unusable(path, 'is not a JSON object');
  }
  const tracking = TrackingSchema.safeParse(fields.tracking);
  if (!tracking.success) {
    return unusable(path, 'has a "tracking" that is neither "on" nor "off"', fields);
  }
  return { kind: 'read', tracking: tracking.data, fields };
}

function unusable(path: string, problem: string, fields: SettingsFields = {}): SettingsReading {
  const file = printableLine(path, LONG_TEXT);
  const message = `Cannot tell whether you turned tracking off: ${file} ${problem}. To write it again, run: npm run cli -- tracking off (or on)`;
  return { kind: 'unusable', message, fields };
}

function parseFields(bytes: Uint8Array): SettingsFields | null {
  try {
    const text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
    const parsed = SettingsSchema.safeParse(JSON.parse(text));
    return parsed.success ? parsed.data : null;
  } catch {
    // Not UTF-8, or not JSON.
    return null;
  }
}

// "No such file" is also the answer when the file or any folder above it is a link to a place
// that is gone, such as a disk that is not connected. So every folder up to the root is checked.
async function isBehindBrokenLink(path: string): Promise<boolean> {
  for (let place = path; place !== dirname(place); place = dirname(place)) {
    const placeExists = await exists(lstat(place));
    const targetExists = await exists(stat(place));
    if (placeExists && !targetExists) {
      return true;
    }
  }
  return false;
}

async function exists(status: Promise<unknown>): Promise<boolean> {
  return status.then(
    () => true,
    () => false,
  );
}

// ── Writing ──────────────────────────────────────────────────────────────────

export type StoreResult = { ok: true; replacedUnusableFile: boolean } | { ok: false; message: string };

// Changes the one field and keeps the others. An unusable file is replaced: this is the command
// its message names as the repair.
export async function storeTrackingChoice(path: string, tracking: TrackingWord): Promise<StoreResult> {
  const earlier = await readSettings(path);
  const text = `${JSON.stringify({ ...earlier.fields, tracking }, null, 2)}\n`;
  const file = printableLine(path, LONG_TEXT);
  if (Buffer.byteLength(text) > MAX_SETTINGS_BYTES) {
    // The indentation can make a file that was just small enough too large to be read again.
    return { ok: false, message: `Cannot write ${file}: it would be too large. Remove other settings from it. Your choice was not stored.` };
  }
  try {
    await mkdir(dirname(path), { recursive: true, mode: PRIVATE_FOLDER });
    await writeFileAtomically(path, text, { permissions: PRIVATE_FILE });
  } catch (error) {
    const fileError = fileSystemError(error);
    if (fileError === null) throw error;
    return { ok: false, message: `Cannot write ${file} (${fileError.code}). Your choice was not stored.` };
  }
  return { ok: true, replacedUnusableFile: earlier.kind === 'unusable' };
}
