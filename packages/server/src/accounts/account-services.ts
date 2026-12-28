import { createHash, randomBytes } from 'node:crypto';
import type { Database } from '../db/database.ts';
import type { Clock, IdSource } from '../ports.ts';

export interface AccountServices {
  database: Database;
  clock: Clock;
  ids: IdSource;
}

// A change that the rules do not allow. The message is a sentence for the page.
export interface AccountRefusal {
  status: 'refused';
  message: string;
}

export function refused(message: string): AccountRefusal {
  return { status: 'refused', message };
}

// For a session or an invitation: whoever holds it is let in, so it is long, random, and never stored.
export function newSecret(): string {
  return randomBytes(32).toString('base64url');
}

// What is stored in its place. A plain hash is enough, because nobody can guess 32 random bytes.
export function hashOfSecret(secret: string): string {
  return createHash('sha256').update(secret).digest('hex');
}

export function daysAfter(time: Date, days: number): Date {
  return new Date(time.getTime() + days * 24 * 60 * 60 * 1000);
}
