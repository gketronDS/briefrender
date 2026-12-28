// Company workspaces and who belongs to them. Every change here locks the workspace first, so two
// changes to one workspace happen one after the other: two owners who leave at the same moment
// cannot leave it without an owner.
import type { SqlRunner } from '../db/database.ts';
import { CAN_BE_SEEN, CANNOT_BE_STORED } from '../projects/names.ts';
import { recordAccess } from './access-events.ts';
import { refused } from './account-services.ts';
import type { AccountRefusal, AccountServices } from './account-services.ts';
import { billingRight, mayManageMembers, readActiveMembership } from './membership.ts';
import type { Membership } from './membership.ts';
import type { Role, SignedInPrincipal, WorkspaceKind } from './signed-in.ts';

const LONGEST_NAME = 100;
// Far more than anyone needs; without a limit one person could fill the database.
const MOST_OWN_COMPANIES = 20;
export const NOT_ALLOWED = 'Only an owner or an admin of this workspace may do this.';
const NO_SUCH_MEMBER = 'This person does not belong to the workspace any more.';

export interface WorkspaceChoice {
  id: string;
  name: string;
  kind: WorkspaceKind;
  role: Role;
}

export interface Member {
  accountId: string;
  email: string;
  name: string | null;
  role: Role;
  managesBilling: boolean;
}

// The person's own workspace first, then the companies by name.
export async function listWorkspaces(services: AccountServices, accountId: string): Promise<WorkspaceChoice[]> {
  return services.database.readSnapshot((sql) => sql.query<WorkspaceChoice>(
    `SELECT w.id, w.name, w.kind, m.role FROM memberships m JOIN workspaces w ON w.id = m.workspace_id
     WHERE m.account_id = $1 AND m.ended_at IS NULL
     ORDER BY w.kind = 'personal' DESC, w.name, w.id`,
    [accountId],
  ));
}

// Every member may see who the others are.
export async function listMembers(services: AccountServices, { workspaceId }: SignedInPrincipal): Promise<Member[]> {
  const rows = await services.database.readSnapshot((sql) => sql.query<{ account_id: string; email: string; name: string | null; role: Role; manages_billing: boolean }>(
    `SELECT m.account_id, a.email, a.name, m.role, m.manages_billing
     FROM memberships m JOIN accounts a ON a.id = m.account_id
     WHERE m.workspace_id = $1 AND m.ended_at IS NULL AND a.erased_at IS NULL
     ORDER BY a.email, a.id`,
    [workspaceId],
  ));
  return rows.map((row) => ({ accountId: row.account_id, email: row.email, name: row.name, role: row.role, managesBilling: billingRight(row.role, row.manages_billing) }));
}

export async function createCompany(services: AccountServices, { accountId }: SignedInPrincipal, wantedName: string): Promise<{ status: 'created'; workspaceId: string } | AccountRefusal> {
  const name = wantedName.trim();
  if ([...name].length > LONGEST_NAME || !CAN_BE_SEEN.test(name) || CANNOT_BE_STORED.test(name)) {
    return refused(`Give the workspace a name of 1 to ${LONGEST_NAME} characters.`);
  }
  const workspaceId = services.ids.newId();
  const now = services.clock.now();
  return services.database.write(async (sql) => {
    // So that two requests at once cannot both find room below the limit.
    await sql.query('SELECT 1 FROM accounts WHERE id = $1 FOR NO KEY UPDATE', [accountId]);
    const [owned] = await sql.query<{ count: number }>(
      `SELECT count(*)::integer AS count FROM memberships m JOIN workspaces w ON w.id = m.workspace_id
       WHERE m.account_id = $1 AND m.role = 'owner' AND m.ended_at IS NULL AND w.kind = 'company'`,
      [accountId],
    );
    if ((owned?.count ?? 0) >= MOST_OWN_COMPANIES) {
      return refused(`You already own ${MOST_OWN_COMPANIES} workspaces, which is the most one person can have.`);
    }
    await sql.query(`INSERT INTO workspaces (id, name, created_at, kind) VALUES ($1, $2, $3, 'company')`, [workspaceId, name, now]);
    await sql.query(`INSERT INTO memberships (workspace_id, account_id, role, created_at) VALUES ($1, $2, 'owner', $3)`, [workspaceId, accountId, now]);
    await recordAccess(sql, { workspaceId, actorAccountId: accountId, action: 'workspace_created', at: now });
    return { status: 'created', workspaceId };
  });
}

// Locks the workspace, then reads what the person who asks may do now. NO KEY: a plain FOR UPDATE
// would also stop everyone who only adds a row that names this workspace, such as someone signing
// in, and two who wait for each other like that are a deadlock.
export async function lockWorkspace(sql: SqlRunner, { workspaceId, accountId }: { workspaceId: string; accountId: string }): Promise<{ kind: string; name: string; asker: Membership | null }> {
  const [workspace] = await sql.query<{ kind: string; name: string }>('SELECT kind, name FROM workspaces WHERE id = $1 FOR NO KEY UPDATE', [workspaceId]);
  if (workspace === undefined) {
    return { kind: 'none', name: '', asker: null };
  }
  return { ...workspace, asker: await readActiveMembership(sql, { workspaceId, accountId }) };
}

// Whoever may not invite any more leaves no invitation behind. Otherwise a removed admin could come
// back with one they had sent to another address of their own.
async function revokeInvitationsBy(sql: SqlRunner, inviterId: string, { workspaceId, accountId }: SignedInPrincipal, now: Date): Promise<void> {
  const revoked = await sql.query<{ id: string }>(
    'UPDATE workspace_invitations SET revoked_at = $3 WHERE workspace_id = $1 AND invited_by = $2 AND accepted_at IS NULL AND revoked_at IS NULL RETURNING id',
    [workspaceId, inviterId, now],
  );
  for (const { id } of revoked) {
    await recordAccess(sql, { workspaceId, actorAccountId: accountId, action: 'invitation_revoked', targetId: id, at: now });
  }
}

// Only an owner may touch an owner, or make one. An admin who could would be an owner by another name.
function mayChange(asker: Membership | null, target: Membership): boolean {
  return asker?.role === 'owner' || (mayManageMembers(asker) && target.role !== 'owner');
}

async function isLastOwner(sql: SqlRunner, target: Membership): Promise<boolean> {
  if (target.role !== 'owner') {
    return false;
  }
  const others = await sql.query(
    `SELECT 1 FROM memberships WHERE workspace_id = $1 AND account_id <> $2 AND role = 'owner' AND ended_at IS NULL LIMIT 1`,
    [target.workspaceId, target.accountId],
  );
  return others.length === 0;
}

export interface MemberChange {
  accountId: string;
  role: Role;
  managesBilling: boolean;
}

export async function changeMember(services: AccountServices, principal: SignedInPrincipal, change: MemberChange): Promise<{ status: 'changed' } | AccountRefusal> {
  const { workspaceId } = principal;
  const now = services.clock.now();
  return services.database.write(async (sql) => {
    const { asker } = await lockWorkspace(sql, principal);
    if (!mayManageMembers(asker)) {
      return refused(NOT_ALLOWED);
    }
    const target = await readActiveMembership(sql, { workspaceId, accountId: change.accountId });
    if (target === null) {
      return refused(NO_SUCH_MEMBER);
    }
    const managesBilling = billingRight(change.role, change.managesBilling);
    const needsOwner = change.role === 'owner' || managesBilling !== target.managesBilling;
    if (!mayChange(asker, target) || (needsOwner && asker?.role !== 'owner')) {
      return refused('Only an owner may change an owner, make one, or decide who manages billing.');
    }
    if (change.role !== 'owner' && (await isLastOwner(sql, target))) {
      return refused('A workspace needs an owner. Make someone else an owner first.');
    }
    // An owner always may, so for one there is nothing to note. Who stops being an owner then has
    // it only when it was given.
    const isGiven = change.role !== 'owner' && managesBilling;
    await sql.query('UPDATE memberships SET role = $3, manages_billing = $4 WHERE workspace_id = $1 AND account_id = $2', [workspaceId, change.accountId, change.role, isGiven]);
    await recordAccess(sql, { workspaceId, actorAccountId: principal.accountId, action: 'member_changed', targetId: change.accountId, detail: { role: change.role, managesBilling }, at: now });
    if (!mayManageMembers({ ...target, role: change.role })) {
      await revokeInvitationsBy(sql, change.accountId, principal, now);
    }
    return { status: 'changed' };
  });
}

// Removes someone, or lets a person leave. The person's work stays, because it belongs to the
// workspace. It counts from the next request on: every request looks the membership up.
export async function endMembership(services: AccountServices, principal: SignedInPrincipal, accountId: string): Promise<{ status: 'ended' } | AccountRefusal> {
  const { workspaceId } = principal;
  const isLeaving = accountId === principal.accountId;
  const now = services.clock.now();
  return services.database.write(async (sql) => {
    const { kind, asker } = await lockWorkspace(sql, principal);
    if (asker === null || (!isLeaving && !mayManageMembers(asker))) {
      return refused(NOT_ALLOWED);
    }
    if (kind === 'personal') {
      return refused('Nobody can leave their personal workspace.');
    }
    const target = await readActiveMembership(sql, { workspaceId, accountId });
    if (target === null) {
      return refused(NO_SUCH_MEMBER);
    }
    if (!isLeaving && !mayChange(asker, target)) {
      return refused('Only an owner may remove an owner.');
    }
    if (await isLastOwner(sql, target)) {
      return refused('A workspace needs an owner. Make someone else an owner first.');
    }
    await sql.query('UPDATE memberships SET ended_at = $3, manages_billing = false WHERE workspace_id = $1 AND account_id = $2', [workspaceId, accountId, now]);
    await recordAccess(sql, { workspaceId, actorAccountId: principal.accountId, action: isLeaving ? 'member_left' : 'member_removed', targetId: accountId, at: now });
    await revokeInvitationsBy(sql, accountId, principal, now);
    return { status: 'ended' };
  });
}
