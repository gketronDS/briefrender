// Checks a reply's shape. A reply that does not fit is refused naming the field, never its
// content: the content was written by other people and can be anything.
import type { z } from 'zod';
import { unexpectedReply } from './github-errors.ts';

export function parseReply<Schema extends z.ZodType>(schema: Schema, raw: unknown, what: string): z.output<Schema> {
  const parsed = schema.safeParse(raw);
  if (parsed.success) {
    return parsed.data;
  }
  // The path holds only list positions and field names from our own schemas.
  const path = parsed.error.issues[0]?.path.join('.') ?? '';
  throw unexpectedReply(what, path === '' ? 'it does not have the expected shape' : `its field "${path}" is missing or not usable`);
}
