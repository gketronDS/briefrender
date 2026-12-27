// The one place where a person turns tracking off: a small settings file in their own
// configuration folder. `npm run cli -- tracking off` writes it and `plan` reads it.
//
// readTrackingChoice is the only function that decides. A setting for a whole workspace or
// account would be looked up there too.
import { link, lstat, mkdir, stat } from 'node:fs/promises';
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
  | UnusableSettings;

export interface UnusableSettings {
  kind: 'unusable';
  // What is wrong and what to do about it, without a capital: other words come before it.
  problem: string;
  // Whether writing the file again can work. If not, `problem` says what to do first.
  canBeReplaced: boolean;
  // What can still be kept when the file is written again, or null when no field can be read.
  fields: SettingsFields | null;
}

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
  if (isInHome && (await isMissing(home)) && (await findBrokenLink(home)) === null) {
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
    return { kind: 'unreadable', message: unusableMessage(settings) };
  }
  return { kind: settings.tracking ?? 'on' };
}

// A missing file is an ordinary answer. Every other failure is 'unusable': the person may have
// turned tracking off in a file that cannot be read now.
export async function readSettings(path: string): Promise<SettingsReading> {
  const reading = await readFileSafely(path, { maxBytes: MAX_SETTINGS_BYTES });
  if (reading.status === 'failed') {
    if (reading.reason === 'not_a_file') return notAFile(path);
    if (reading.reason === 'too_large') return replaceable(path, `is larger than ${MAX_SETTINGS_BYTES / 1_000} KB`);
    const { errorCode } = reading.reason;
    if (errorCode !== 'ENOENT') return notReadable(path, errorCode);
    const brokenLink = await findBrokenLink(path);
    if (brokenLink !== null) return behindBrokenLink(path, brokenLink);
    return { kind: 'read', tracking: undefined, fields: {} };
  }

  const fields = parseFields(reading.bytes);
  if (fields === null) {
    return replaceable(path, 'is not a JSON object');
  }
  const wrongCapitals = Object.keys(fields).filter((name) => name !== 'tracking' && name.toLowerCase() === 'tracking');
  if (wrongCapitals.length > 0) {
    // Left out of the fields to keep; it would make the file unusable again.
    const otherFields = Object.fromEntries(Object.entries(fields).filter(([name]) => !wrongCapitals.includes(name)));
    return replaceable(path, 'has a "tracking" that is not written in small letters', otherFields);
  }
  const tracking = TrackingSchema.safeParse(fields.tracking);
  if (!tracking.success) {
    return replaceable(path, 'has a "tracking" that is neither "on" nor "off"', fields);
  }
  return { kind: 'read', tracking: tracking.data, fields };
}

export function unusableMessage(settings: UnusableSettings): string {
  return `Cannot tell whether you turned tracking off: ${settings.problem}`;
}

const CHOOSE_AGAIN = 'run: npm run cli -- tracking off (or on)';

function replaceable(path: string, problem: string, fields: SettingsFields | null = null): UnusableSettings {
  const file = printableLine(path, LONG_TEXT);
  return { kind: 'unusable', problem: `${file} ${problem}. To write it again, ${CHOOSE_AGAIN}`, canBeReplaced: true, fields };
}

// `firstStep` is what the person must do before a choice can be stored.
function notReplaceable(path: string, problem: string, firstStep: string): UnusableSettings {
  const file = printableLine(path, LONG_TEXT);
  return { kind: 'unusable', problem: `${file} ${problem}. ${firstStep}, then ${CHOOSE_AGAIN}`, canBeReplaced: false, fields: null };
}

async function notAFile(path: string): Promise<UnusableSettings> {
  // A link to a folder is not a folder itself, and can be replaced.
  const status = await lstat(path).catch(() => null);
  return status?.isDirectory() ? notReplaceable(path, 'is a folder, not a file', 'Move that folder away') : replaceable(path, 'is not an ordinary file');
}

async function notReadable(path: string, errorCode: string): Promise<UnusableSettings> {
  const problem = `cannot be read (${errorCode})`;
  // When even its status cannot be asked for, the trouble is in a folder above the file.
  if (await exists(lstat(path))) {
    return replaceable(path, problem);
  }
  return notReplaceable(path, problem, `Make sure that ${printableLine(dirname(path), LONG_TEXT)} is a folder you can open`);
}

function behindBrokenLink(path: string, link: string): UnusableSettings {
  if (link === path) {
    return replaceable(path, 'is a link that leads nowhere');
  }
  const problem = `cannot be read, because ${printableLine(link, LONG_TEXT)} is a link that leads nowhere`;
  return notReplaceable(path, problem, 'Connect what it leads to, or remove that link');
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
async function findBrokenLink(path: string): Promise<string | null> {
  for (let place = path; place !== dirname(place); place = dirname(place)) {
    const placeExists = await exists(lstat(place));
    const targetExists = await exists(stat(place));
    if (placeExists && !targetExists) {
      return place;
    }
  }
  return null;
}

async function exists(status: Promise<unknown>): Promise<boolean> {
  return status.then(
    () => true,
    () => false,
  );
}

// ── Writing ──────────────────────────────────────────────────────────────────

// What happened to an earlier file that could not be used.
export type Replacement = { kind: 'fields-kept' } | { kind: 'copied'; copyPath: string } | { kind: 'not-copied'; code: string };
// `replacement` is null when there was no file, or its fields were read and kept as usual.
export type StoreResult = { ok: true; replacement: Replacement | null } | { ok: false; message: string };

const CANNOT_WRITE_ADVICE = 'Make sure that you may write in its folder and that the disk has space, then run the command again.';

// Changes the one field and keeps the others. An unusable file is replaced where that can work:
// this is the command its message names as the repair.
export async function storeTrackingChoice(path: string, tracking: TrackingWord): Promise<StoreResult> {
  const earlier = await readSettings(path);
  if (earlier.kind === 'unusable' && !earlier.canBeReplaced) {
    return { ok: false, message: `Your choice was not stored: ${earlier.problem}` };
  }
  const settings = { ...earlier.fields, tracking };
  const indented = `${JSON.stringify(settings, null, 2)}\n`;
  // The indentation can make a file that was just small enough too large to be read again.
  const text = Buffer.byteLength(indented) <= MAX_SETTINGS_BYTES ? indented : JSON.stringify(settings);
  const file = printableLine(path, LONG_TEXT);
  if (Buffer.byteLength(text) > MAX_SETTINGS_BYTES) {
    return { ok: false, message: `Cannot write ${file}: it would be too large. Remove other settings from it. Your choice was not stored.` };
  }
  // The choice is stored even when no copy can be made: an opt-out must not depend on that.
  const replacement = earlier.kind === 'unusable' ? await keepUnusableFile(path, earlier) : null;
  try {
    await mkdir(dirname(path), { recursive: true, mode: PRIVATE_FOLDER });
    await writeFileAtomically(path, text, { permissions: PRIVATE_FILE });
  } catch (error) {
    const fileError = fileSystemError(error);
    if (fileError === null) throw error;
    return { ok: false, message: `Your choice was not stored: ${file} cannot be written (${fileError.code}). ${CANNOT_WRITE_ADVICE}` };
  }
  return { ok: true, replacement };
}

export const MAX_COPIES = 100;

// Gives a file whose fields cannot be read a second name (a hard link) before it is replaced.
// Renaming it would leave a moment without any settings file, which plan would take as "on".
// A second name also needs no permission to read the file, and never replaces an earlier copy.
async function keepUnusableFile(path: string, earlier: UnusableSettings): Promise<Replacement> {
  if (earlier.fields !== null) {
    return { kind: 'fields-kept' };
  }
  let code = '';
  for (let number = 1; number <= MAX_COPIES; number += 1) {
    const copyPath = number === 1 ? `${path}.unusable` : `${path}.unusable-${number}`;
    try {
      await link(path, copyPath);
      return { kind: 'copied', copyPath };
    } catch (error) {
      const fileError = fileSystemError(error);
      if (fileError === null) throw error;
      code = fileError.code;
      // Only a name that is taken is worth another try.
      if (code !== 'EEXIST') break;
    }
  }
  return { kind: 'not-copied', code };
}
