// A browser that is signed in. The session lives in the database and not in the cookie, so signing
// out, or removing someone from a workspace, counts from the next request on.
import type { SqlRunner } from '../db/database.ts';
import { daysAfter, hashOfSecret, newSecret, refused } from './account-services.ts';
import type { AccountRefusal, AccountServices } from './account-services.ts';
import { billingRight, readActiveMembership } from './membership.ts';
import { actorOf } from './signed-in.ts';
import type { Role, SignedInPerson, WorkspaceKind } from './signed-in.ts';

// Then the person signs in again, however often the session is used.
export const SESSION_DAYS = 30;
// And after this long without a visit.
const UNUSED_DAYS = 7;
// "Last used" is written at most this often, so that reading a page is not a write each time.
const NOTE_USE_AFTER_MS = 60 * 60 * 1000;

// In the workspace of the person's newest session when they still belong to it, otherwise in their own.
export async function startSession(sql: SqlRunner, accountId: string, now: Date): Promise<{ sessionSecret: string; workspaceId: string }> {
  // Sessions that ran out are of no use to anyone. This person's go now.
  const [previous] = await sql.query<{ workspace_id: string }>(
    'SELECT workspace_id FROM sessions WHERE account_id = $1 ORDER BY last_used_at DESC LIMIT 1',
    [accountId],
  );
  await sql.query('DELETE FROM sessions WHERE account_id = $1 AND expires_at <= $2', [accountId, now]);
  const membership = previous === undefined ? null : await readActiveMembership(sql, { workspaceId: previous.workspace_id, accountId });
  const workspaceId = membership?.workspaceId ?? (await personalWorkspaceOf(sql, accountId));
  const sessionSecret = newSecret();
  await sql.query(
    'INSERT INTO sessions (secret_sha256, account_id, workspace_id, created_at, last_used_at, expires_at) VALUES ($1, $2, $3, $4, $4, $5)',
    [hashOfSecret(sessionSecret), accountId, workspaceId, now, daysAfter(now, SESSION_DAYS)],
  );
  return { sessionSecret, workspaceId };
}

async function personalWorkspaceOf(sql: SqlRunner, accountId: string): Promise<string> {
  const [row] = await sql.query<{ id: string }>('SELECT id FROM workspaces WHERE personal_account_id = $1', [accountId]);
  if (row === undefined) {
    throw new Error('An account has no personal workspace.');
  }
  return row.id;
}

interface SessionRow {
  account_id: string;
  email: string;
  name: string | null;
  last_used_at: Date;
  workspace_id: string;
  workspace_name: string;
  kind: WorkspaceKind;
  // Null when the person does not belong to the session's workspace any more.
  role: Role | null;
  manages_billing: boolean | null;
}

const FIND_SESSION = `
  SELECT s.account_id, a.email, a.name, s.last_used_at, w.id AS workspace_id, w.name AS workspace_name, w.kind,
         m.role, m.manages_billing
  FROM sessions s
  JOIN accounts a ON a.id = s.account_id AND a.erased_at IS NULL
  JOIN workspaces w ON w.id = s.workspace_id
  LEFT JOIN memberships m ON m.workspace_id = s.workspace_id AND m.account_id = s.account_id AND m.ended_at IS NULL
  WHERE s.secret_sha256 = $1 AND s.expires_at > $2 AND s.last_used_at > $3`;

// Who is asking, or null when nobody is signed in with this secret. Asked for every request.
export async function findSignedIn(services: AccountServices, sessionSecret: string): Promise<SignedInPerson | null> {
  const now = services.clock.now();
  const hash = hashOfSecret(sessionSecret);
  const read = (sql: SqlRunner) => sql.query<SessionRow>(FIND_SESSION, [hash, now, daysAfter(now, -UNUSED_DAYS)]);
  let [row] = await services.database.readSnapshot(read);
  if (row === undefined) {
    return null;
  }
  const isUseOld = now.getTime() - row.last_used_at.getTime() > NOTE_USE_AFTER_MS;
  if (row.role === null || isUseOld) {
    // Someone who was removed goes on in their own workspace.
    const { account_id: accountId, role } = row;
    await services.database.write(async (sql) => {
      if (role === null) {
        await sql.query('UPDATE sessions SET workspace_id = $2 WHERE secret_sha256 = $1', [hash, await personalWorkspaceOf(sql, accountId)]);
      }
      await sql.query('UPDATE sessions SET last_used_at = $2 WHERE secret_sha256 = $1', [hash, now]);
    });
    [row] = await services.database.readSnapshot(read);
  }
  return row === undefined ? null : personOf(row);
}

function personOf(row: SessionRow): SignedInPerson | null {
  if (row.role === null) {
    return null;
  }
  return {
    principal: {
      workspaceId: row.workspace_id,
      actor: actorOf(row.account_id),
      accountId: row.account_id,
      role: row.role,
      managesBilling: billingRight(row.role, row.manages_billing ?? false),
    },
    email: row.email,
    name: row.name,
    workspace: { id: row.workspace_id, name: row.workspace_name, kind: row.kind },
  };
}

export async function endSession(services: AccountServices, sessionSecret: string): Promise<void> {
  await services.database.write((sql) => sql.query('DELETE FROM sessions WHERE secret_sha256 = $1', [hashOfSecret(sessionSecret)]));
}

// "Sign out everywhere", such as after a computer was lost.
export async function endAllSessions(services: AccountServices, accountId: string): Promise<void> {
  await services.database.write((sql) => sql.query('DELETE FROM sessions WHERE account_id = $1', [accountId]));
}

// Only this browser moves. Another one of the same person stays where it is.
export async function switchWorkspace(services: AccountServices, sessionSecret: string, input: { accountId: string; workspaceId: string }): Promise<{ status: 'switched' } | AccountRefusal> {
  return services.database.write(async (sql) => {
    if ((await readActiveMembership(sql, input)) === null) {
      return refused('You do not belong to this workspace.');
    }
    await sql.query('UPDATE sessions SET workspace_id = $3 WHERE secret_sha256 = $1 AND account_id = $2', [hashOfSecret(sessionSecret), input.accountId, input.workspaceId]);
    return { status: 'switched' };
  });
}
