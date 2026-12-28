// Inviting a colleague into a company workspace. The link alone lets nobody in: whoever opens it
// must be signed in with the address it was made for.
import type { SqlRunner } from '../db/database.ts';
import { recordAccess } from './access-events.ts';
import { daysAfter, hashOfSecret, newSecret, refused } from './account-services.ts';
import type { AccountRefusal, AccountServices } from './account-services.ts';
import { readEmailAddress } from './email-address.ts';
import { lockWorkspace, NOT_ALLOWED } from './members.ts';
import { mayManageMembers } from './membership.ts';
import type { SignedInPrincipal } from './signed-in.ts';

export type InvitedRole = 'admin' | 'member';

const VALID_DAYS = 7;
// Each can send a mail to a stranger, so nobody gets to send many.
const MOST_IN_A_DAY = 50;

export interface OpenInvitation {
  id: string;
  email: string;
  role: InvitedRole;
  expiresAt: Date;
}

export interface InvitationMessage {
  invitationId: string;
  workspaceId: string;
  to: string;
  workspaceName: string;
  // The address of who invites, because a name can say anything.
  invitedBy: string;
  role: InvitedRole;
  // Never log it: it is the invitation.
  secret: string;
  expiresAt: Date;
}

// Puts the mail with the invitation, in the same transaction. So it does database work only.
export type AnnounceInvitation = (sql: SqlRunner, message: InvitationMessage) => Promise<void>;

export type InviteOutcome = { status: 'invited'; invitationId: string; secret: string; expiresAt: Date } | AccountRefusal;

export async function inviteMember(services: AccountServices, principal: SignedInPrincipal, wanted: { email: string; role: InvitedRole }, announce?: AnnounceInvitation): Promise<InviteOutcome> {
  const email = readEmailAddress(wanted.email);
  if (email === null) {
    return refused('This is not an email address.');
  }
  const { workspaceId, accountId } = principal;
  const invitation = { id: services.ids.newId(), secret: newSecret() };
  const now = services.clock.now();
  const expiresAt = daysAfter(now, VALID_DAYS);
  return services.database.write(async (sql) => {
    const { kind, name, asker } = await lockWorkspace(sql, principal);
    if (!mayManageMembers(asker)) {
      return refused(NOT_ALLOWED);
    }
    if (kind !== 'company') {
      return refused('Only you can be in your personal workspace. Make a workspace for your company first.');
    }
    // One person's invitations are counted over all workspaces. The lock keeps the count right when
    // the person invites in two workspaces at once.
    const [asking] = await sql.query<{ email: string }>('SELECT email FROM accounts WHERE id = $1 FOR NO KEY UPDATE', [accountId]);
    const [sent] = await sql.query<{ count: number }>('SELECT count(*)::integer AS count FROM workspace_invitations WHERE invited_by = $1 AND created_at > $2', [accountId, daysAfter(now, -1)]);
    if ((sent?.count ?? 0) >= MOST_IN_A_DAY) {
      return refused(`You have sent ${MOST_IN_A_DAY} invitations in the last 24 hours. Try again tomorrow.`);
    }
    const alreadyIn = await sql.query(
      `SELECT 1 FROM memberships m JOIN accounts a ON a.id = m.account_id WHERE m.workspace_id = $1 AND m.ended_at IS NULL AND a.email = $2 LIMIT 1`,
      [workspaceId, email],
    );
    if (alreadyIn.length > 0) {
      return refused('This person is already in the workspace.');
    }
    await sql.query('UPDATE workspace_invitations SET revoked_at = $3 WHERE workspace_id = $1 AND email = $2 AND accepted_at IS NULL AND revoked_at IS NULL', [workspaceId, email, now]);
    await sql.query(
      `INSERT INTO workspace_invitations (id, workspace_id, email, role, secret_sha256, invited_by, created_at, expires_at) VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
      [invitation.id, workspaceId, email, wanted.role, hashOfSecret(invitation.secret), accountId, now, expiresAt],
    );
    await recordAccess(sql, { workspaceId, actorAccountId: accountId, action: 'member_invited', targetId: invitation.id, detail: { role: wanted.role }, at: now });
    await announce?.(sql, { invitationId: invitation.id, workspaceId, to: email, workspaceName: name, invitedBy: asking?.email ?? '', role: wanted.role, secret: invitation.secret, expiresAt });
    return { status: 'invited', invitationId: invitation.id, secret: invitation.secret, expiresAt };
  });
}

// Empty for someone who may not invite: the addresses are of people who are not members yet.
export async function listInvitations(services: AccountServices, { workspaceId, role }: SignedInPrincipal): Promise<OpenInvitation[]> {
  if (role === 'member') {
    return [];
  }
  const rows = await services.database.readSnapshot((sql) => sql.query<{ id: string; email: string; role: InvitedRole; expires_at: Date }>(
    `SELECT id, email, role, expires_at FROM workspace_invitations
     WHERE workspace_id = $1 AND accepted_at IS NULL AND revoked_at IS NULL AND expires_at > $2
     ORDER BY email`,
    [workspaceId, services.clock.now()],
  ));
  return rows.map(({ id, email, role: invitedRole, expires_at: expiresAt }) => ({ id, email, role: invitedRole, expiresAt }));
}

export async function revokeInvitation(services: AccountServices, principal: SignedInPrincipal, invitationId: string): Promise<{ status: 'revoked' } | AccountRefusal> {
  const { workspaceId, accountId } = principal;
  const now = services.clock.now();
  return services.database.write(async (sql) => {
    const { asker } = await lockWorkspace(sql, principal);
    if (!mayManageMembers(asker)) {
      return refused(NOT_ALLOWED);
    }
    const revoked = await sql.query(
      'UPDATE workspace_invitations SET revoked_at = $3 WHERE workspace_id = $1 AND id = $2 AND accepted_at IS NULL AND revoked_at IS NULL RETURNING id',
      [workspaceId, invitationId, now],
    );
    if (revoked.length === 0) {
      return refused('This invitation is not open any more.');
    }
    await recordAccess(sql, { workspaceId, actorAccountId: accountId, action: 'invitation_revoked', targetId: invitationId, at: now });
    return { status: 'revoked' };
  });
}

// One sentence for every reason but the address, so that a link tells a stranger nothing.
const NOT_VALID = 'This invitation is not valid any more. Ask for a new one.';

export async function acceptInvitation(services: AccountServices, accountId: string, secret: string): Promise<{ status: 'joined'; workspaceId: string } | AccountRefusal> {
  const hash = hashOfSecret(secret);
  const now = services.clock.now();
  return services.database.write(async (sql) => {
    // Found first without a lock, because the workspace is locked before anything in it.
    const [found] = await sql.query<{ workspace_id: string }>('SELECT workspace_id FROM workspace_invitations WHERE secret_sha256 = $1', [hash]);
    if (found === undefined) {
      return refused(NOT_VALID);
    }
    const workspaceId = found.workspace_id;
    const { asker } = await lockWorkspace(sql, { workspaceId, accountId });
    const [invitation] = await sql.query<{ id: string; email: string; role: InvitedRole }>(
      `SELECT id, email, role FROM workspace_invitations
       WHERE secret_sha256 = $1 AND accepted_at IS NULL AND revoked_at IS NULL AND expires_at > $2`,
      [hash, now],
    );
    if (invitation === undefined) {
      // A second press, or a reload, of someone who has joined with it.
      return asker === null ? refused(NOT_VALID) : { status: 'joined', workspaceId };
    }
    const [account] = await sql.query<{ email: string | null }>('SELECT email FROM accounts WHERE id = $1', [accountId]);
    if (account?.email !== invitation.email) {
      return refused('This invitation is for another email address. Sign in with the address it was sent to.');
    }
    await sql.query('UPDATE workspace_invitations SET accepted_at = $2, accepted_by = $3 WHERE id = $1', [invitation.id, now, accountId]);
    // Someone who is in already keeps the role they have.
    if (asker === null) {
      await sql.query(
        `INSERT INTO memberships (workspace_id, account_id, role, created_at) VALUES ($1, $2, $3, $4)
         ON CONFLICT (workspace_id, account_id) DO UPDATE SET role = $3, manages_billing = false, created_at = $4, ended_at = NULL`,
        [workspaceId, accountId, invitation.role, now],
      );
      await recordAccess(sql, { workspaceId, actorAccountId: accountId, action: 'member_joined', targetId: invitation.id, detail: { role: invitation.role }, at: now });
    }
    return { status: 'joined', workspaceId };
  });
}
