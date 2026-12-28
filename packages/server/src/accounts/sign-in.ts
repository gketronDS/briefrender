// What happens when the sign-in provider has said who someone is: the person's account is found, or
// made on the first visit, and the browser gets a session.
import type { SqlRunner } from '../db/database.ts';
import { CAN_BE_SEEN, CANNOT_BE_STORED } from '../projects/names.ts';
import { recordAccess } from './access-events.ts';
import { refused } from './account-services.ts';
import type { AccountRefusal, AccountServices } from './account-services.ts';
import { readEmailAddress } from './email-address.ts';
import { startSession } from './sessions.ts';

// Checked already: it comes from the provider itself, not from the browser.
export interface ProvidedIdentity {
  issuer: string;
  // The provider's own name for the person. It stays the same when the address changes.
  subject: string;
  email: string;
  isEmailVerified: boolean;
  name: string | null;
}

// `sessionSecret` is for the browser's cookie and nothing else.
export type SignInOutcome = { status: 'signed_in'; accountId: string; sessionSecret: string } | AccountRefusal;

const LONGEST_NAME = 200;

export async function signIn(services: AccountServices, identity: ProvidedIdentity): Promise<SignInOutcome> {
  const email = readEmailAddress(identity.email);
  // An invitation is bound to an address, so an address that nobody confirmed must not count.
  if (email === null || !identity.isEmailVerified) {
    return refused('Your email address is not confirmed yet. Confirm it with the sign-in service, then sign in again.');
  }
  const now = services.clock.now();
  const person = { ...identity, email, name: readName(identity.name), now };
  const ids = { account: services.ids.newId(), workspace: services.ids.newId() };
  return services.database.write(async (sql) => {
    // Two first visits at the same moment, such as from two tabs, must not make two accounts.
    await sql.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [JSON.stringify([identity.issuer, identity.subject])]);
    const known = await findAccount(sql, identity);
    if (known?.isErased === true) {
      return refused('This account was erased. It cannot be used any more.');
    }
    const accountId = known?.id ?? ids.account;
    if (known === null) {
      await createAccount(sql, ids, person);
    } else {
      await sql.query('UPDATE accounts SET email = $2, name = $3 WHERE id = $1', [accountId, person.email, person.name]);
    }
    const { sessionSecret, workspaceId } = await startSession(sql, accountId, now);
    await recordAccess(sql, { workspaceId, actorAccountId: accountId, action: 'signed_in', at: now });
    return { status: 'signed_in', accountId, sessionSecret };
  });
}

async function findAccount(sql: SqlRunner, { issuer, subject }: ProvidedIdentity): Promise<{ id: string; isErased: boolean } | null> {
  const [row] = await sql.query<{ id: string; erased_at: Date | null }>(
    'SELECT a.id, a.erased_at FROM account_identities i JOIN accounts a ON a.id = i.account_id WHERE i.issuer = $1 AND i.subject = $2',
    [issuer, subject],
  );
  return row === undefined ? null : { id: row.id, isErased: row.erased_at !== null };
}

interface NewPerson {
  issuer: string;
  subject: string;
  email: string;
  name: string | null;
  now: Date;
}

async function createAccount(sql: SqlRunner, ids: { account: string; workspace: string }, { issuer, subject, email, name, now }: NewPerson): Promise<void> {
  await sql.query('INSERT INTO accounts (id, email, name, created_at) VALUES ($1, $2, $3, $4)', [ids.account, email, name, now]);
  await sql.query('INSERT INTO account_identities (issuer, subject, account_id, created_at) VALUES ($1, $2, $3, $4)', [issuer, subject, ids.account, now]);
  // Its name says nothing about the person, so erasing the person leaves nothing behind in it.
  await sql.query(
    `INSERT INTO workspaces (id, name, created_at, kind, personal_account_id) VALUES ($1, 'Personal', $2, 'personal', $3)`,
    [ids.workspace, now, ids.account],
  );
  await sql.query(`INSERT INTO memberships (workspace_id, account_id, role, created_at) VALUES ($1, $2, 'owner', $3)`, [ids.workspace, ids.account, now]);
}

// A name is only for show, so one that cannot be stored is left out and stops nobody.
function readName(text: string | null): string | null {
  const name = [...(text ?? '').trim()].slice(0, LONGEST_NAME).join('');
  return CAN_BE_SEEN.test(name) && !CANNOT_BE_STORED.test(name) ? name : null;
}
