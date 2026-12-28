// Which version of which project: what a save answers, and what its receipt remembers.
import { z } from 'zod';

export const VersionRefSchema = z.object({
  projectId: z.string(),
  versionNumber: z.number().int(),
  // A number alone is not enough: after a backup is restored, another version can have it.
  versionId: z.string(),
});

// Call this first on every project or version id that comes from outside. PostgreSQL reads an id
// in capitals as the same one, but the code compares ids as text and hashes them into requests.
export function normalizedId(id: string): string {
  return id.toLowerCase();
}

export type VersionRef = z.output<typeof VersionRefSchema>;

export const NextVersionRefSchema = VersionRefSchema.extend({
  // The plan's own counter, which edits raise; null when the version has no plan.
  planRevision: z.number().int().nullable(),
});

export type NextVersionRef = z.output<typeof NextVersionRefSchema>;
