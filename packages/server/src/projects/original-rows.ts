// The rows about a project's original upload. Opening and editing never read the file itself.
import type { SqlRunner } from '../db/database.ts';
import type { Principal } from '../ports.ts';
import { insertObjects } from './insert-version.ts';
import type { OriginalFile } from './original-file.ts';

// A project's original is the file that the deck of its newest version was read from. This joins
// that deck and that file to the row called `project` in the statement around it. An older
// version may have come from another file, which is kept too but is no longer the original.
export const JOIN_NEWEST_DECK_AND_ORIGINAL = `
  JOIN project_versions AS newest
    ON newest.workspace_id = project.workspace_id AND newest.project_id = project.id AND newest.number = project.head_version
  JOIN decks AS newest_deck
    ON newest_deck.workspace_id = project.workspace_id AND newest_deck.project_id = project.id AND newest_deck.sha256 = newest.deck_sha256
  LEFT JOIN project_originals AS original
    ON original.workspace_id = project.workspace_id AND original.project_id = project.id
    AND original.object_sha256 = newest_deck.source_sha256`;

// A file that this project already keeps stays as it is, with the name it was first given.
export async function insertOriginal(sql: SqlRunner, principal: Principal, input: { projectId: string; file: OriginalFile; createdAt: Date }): Promise<void> {
  const { projectId, file, createdAt } = input;
  await insertObjects(sql, principal, [file], createdAt);
  await sql.query(
    `INSERT INTO project_originals (workspace_id, project_id, object_sha256, file_name, created_at)
     VALUES ($1, $2, $3, $4, $5) ON CONFLICT DO NOTHING`,
    [principal.workspaceId, projectId, file.sha256, file.fileName, createdAt],
  );
}
