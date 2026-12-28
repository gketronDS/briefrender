// The record of who let whom in. Written in the transaction of the change itself, so there is never
// one without the other.
import type { SqlRunner } from '../db/database.ts';

export type AccessAction =
  | 'signed_in' | 'workspace_created'
  | 'member_invited' | 'invitation_revoked' | 'member_joined' | 'member_changed' | 'member_removed' | 'member_left';

export interface AccessEvent {
  workspaceId: string;
  actorAccountId: string;
  action: AccessAction;
  targetId?: string;
  // Never an address or a name: this record is not erased with a person.
  detail?: Record<string, string | boolean>;
  at: Date;
}

export async function recordAccess(sql: SqlRunner, { workspaceId, actorAccountId, action, targetId, detail, at }: AccessEvent): Promise<void> {
  await sql.query(
    'INSERT INTO access_events (workspace_id, actor_account_id, action, target_id, detail, created_at) VALUES ($1, $2, $3, $4, $5, $6)',
    [workspaceId, actorAccountId, action, targetId ?? null, detail === undefined ? null : JSON.stringify(detail), at],
  );
}
