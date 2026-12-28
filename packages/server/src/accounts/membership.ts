// What a person may do in a workspace. These are the only rules about roles; whoever needs one asks
// here, inside the transaction that makes the change.
import type { SqlRunner } from '../db/database.ts';
import type { Role } from './signed-in.ts';

export interface Membership {
  workspaceId: string;
  accountId: string;
  role: Role;
  managesBilling: boolean;
}

interface MembershipRow {
  role: Role;
  manages_billing: boolean;
}

// Null when the person does not belong to the workspace, or does not any more. The row stays locked
// until the transaction ends, so nobody can be removed between this answer and the change.
// When a transaction also locks the workspace, it does that first.
export async function readActiveMembership(sql: SqlRunner, { workspaceId, accountId }: { workspaceId: string; accountId: string }): Promise<Membership | null> {
  const [row] = await sql.query<MembershipRow>(
    `SELECT role, manages_billing FROM memberships
     WHERE workspace_id = $1 AND account_id = $2 AND ended_at IS NULL
     FOR SHARE`,
    [workspaceId, accountId],
  );
  return row === undefined ? null : { workspaceId, accountId, role: row.role, managesBilling: billingRight(row.role, row.manages_billing) };
}

export function billingRight(role: Role, wasGiven: boolean): boolean {
  return role === 'owner' || wasGiven;
}

export function mayManageBilling(membership: Membership | null): boolean {
  return membership?.managesBilling ?? false;
}

export function mayManageMembers(membership: Membership | null): boolean {
  return membership?.role === 'owner' || membership?.role === 'admin';
}
