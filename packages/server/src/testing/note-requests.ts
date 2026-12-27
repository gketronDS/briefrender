// A stand-in for a real operation, to test how requests are carried out: its only work is to
// write one row in a table of its own.
import type { Database } from '../db/database.ts';
import { mutationIdFor, requestSha256 } from '../db/run-mutation.ts';
import type { MutationRequest } from '../db/run-mutation.ts';
import { LOCAL_PRINCIPAL } from '../ports.ts';

export interface NoteValue {
  note: string;
}

export async function createNotesTable(database: Database): Promise<void> {
  await database.write((sql) => sql.query('CREATE TABLE notes (project_id uuid, note text)'));
}

export function noteRequest(projectId: string, note: string, changes: Partial<MutationRequest<NoteValue>> = {}): MutationRequest<NoteValue> {
  const hash = requestSha256('note', [projectId, note]);
  return {
    principal: LOCAL_PRINCIPAL,
    mutationId: mutationIdFor('note', hash),
    operation: 'note',
    requestSha256: hash,
    lockProjectId: projectId,
    parseValue: (raw) => raw as NoteValue,
    work: async (sql) => {
      await sql.query('INSERT INTO notes VALUES ($1, $2)', [projectId, note]);
      return { status: 'done', projectId, value: { note } };
    },
    ...changes,
  };
}

export async function countNotes(database: Database, projectId: string): Promise<number> {
  const rows = await database.readSnapshot((sql) => sql.query('SELECT note FROM notes WHERE project_id = $1', [projectId]));
  return rows.length;
}
