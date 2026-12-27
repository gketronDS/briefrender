// The name a person gives to a project.
import type { ProjectRefusal } from './refusals.ts';

export type NameResult = { status: 'read'; name: string } | { status: 'refused'; refusal: ProjectRefusal };

const LONGEST_PROJECT_NAME = 200;
// PostgreSQL's text cannot hold U+0000, and UTF-8 cannot hold half of a character pair.
export const CANNOT_BE_STORED = /[\0\p{Cs}]/u;
// Anything but a space, a control character or a character that draws nothing. A joiner inside an
// emoji draws nothing either, but the emoji around it does, so such a name is fine.
export const CAN_BE_SEEN = /[^\p{Z}\p{Cc}\p{Cf}\p{Default_Ignorable_Code_Point}]/u;

export function readProjectName(text: string): NameResult {
  const name = text.trim();
  // Spreading gives whole characters, which is also how the database counts them.
  const characters = [...name].length;
  if (characters < 1 || characters > LONGEST_PROJECT_NAME) {
    return refused(`A project name must have 1 to ${LONGEST_PROJECT_NAME} characters.`);
  }
  if (CANNOT_BE_STORED.test(name)) {
    return refused('The project name holds a character that cannot be saved.');
  }
  if (!CAN_BE_SEEN.test(name)) {
    return refused('A project name must have at least one character that can be seen.');
  }
  return { status: 'read', name };
}

function refused(message: string): NameResult {
  return { status: 'refused', refusal: { code: 'invalid_name', message } };
}
