// Why a JSON input cannot be used, for every command that reads one.
import { z } from 'zod';
import { LONG_TEXT, printableLine } from '../../../packages/contracts/src/printable-text.ts';

// The first problem in one line, such as 'scenes.0.duration: <message>'. A key in the file can
// be any text, and a message can repeat a value, so both are escaped.
export function firstProblem(error: unknown): string {
  if (error instanceof z.ZodError) {
    const issue = error.issues[0];
    const issuePath = printableLine(issue?.path.join('.') ?? '');
    return `${issuePath === '' ? '(top level)' : issuePath}: ${printableLine(issue?.message ?? 'invalid', LONG_TEXT)}`;
  }
  if (error instanceof SyntaxError) {
    return 'not valid JSON';
  }
  return error instanceof Error ? printableLine(error.message, LONG_TEXT) : 'unreadable';
}
