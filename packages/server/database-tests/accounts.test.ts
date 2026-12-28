// People, workspaces, sessions and invitations, on a real PostgreSQL.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { after, before, beforeEach, test } from 'node:test';
import type { AccountServices } from '../src/accounts/account-services.ts';
import { daysAfter } from '../src/accounts/account-services.ts';
import { acceptInvitation, inviteMember, listInvitations, revokeInvitation } from '../src/accounts/invitations.ts';
import { changeMember, createCompany, endMembership, listMembers, listWorkspaces } from '../src/accounts/members.ts';
import { mayManageBilling, readActiveMembership } from '../src/accounts/membership.ts';
import { endAllSessions, endSession, findSignedIn, switchWorkspace } from '../src/accounts/sessions.ts';
import { signIn } from '../src/accounts/sign-in.ts';
import type { ProvidedIdentity } from '../src/accounts/sign-in.ts';
import type { Role, SignedInPerson } from '../src/accounts/signed-in.ts';
import { createTestDatabase } from '../src/testing/test-database.ts';
import type { TestDatabase } from '../src/testing/test-database.ts';

const ISSUER = 'https://sign-in.example';
let testDatabase: TestDatabase;
let services: AccountServices;
let now: Date;

before(async () => {
  testDatabase = await createTestDatabase({ migrated: true });
  services = { database: testDatabase.database, clock: { now: () => now }, ids: { newId: randomUUID } };
});
after(() => testDatabase.drop());
beforeEach(() => {
  now = new Date('2026-03-01T12:00:00Z');
});

const query = <Row>(text: string, values: unknown[] = []) => testDatabase.database.write((sql) => sql.query<Row>(text, values));
const passDays = (days: number) => { now = daysAfter(now, days); };

function identity(changes: Partial<ProvidedIdentity> = {}): ProvidedIdentity {
  const subject = `user_${randomUUID()}`;
  return { issuer: ISSUER, subject, email: `${subject}@example.com`, isEmailVerified: true, name: 'Ada', ...changes };
}

interface Visitor {
  accountId: string;
  secret: string;
  email: string;
  // As the server sees them now.
  look(): Promise<SignedInPerson>;
}

async function visit(who = identity()): Promise<Visitor> {
  const outcome = await signIn(services, who);
  assert.ok(outcome.status === 'signed_in', JSON.stringify(outcome));
  const { accountId, sessionSecret: secret } = outcome;
  return { accountId, secret, email: who.email, look: async () => (await findSignedIn(services, secret)) ?? assert.fail('not signed in') };
}

async function openCompany(): Promise<{ owner: Visitor; workspaceId: string }> {
  const owner = await visit();
  const created = await createCompany(services, (await owner.look()).principal, 'Acme');
  assert.ok(created.status === 'created');
  await switchWorkspace(services, owner.secret, { accountId: owner.accountId, workspaceId: created.workspaceId });
  return { owner, workspaceId: created.workspaceId };
}

async function join(company: { owner: Visitor; workspaceId: string }, role: Role): Promise<Visitor> {
  const person = await visit();
  const by = (await company.owner.look()).principal;
  const invited = await inviteMember(services, by, { email: person.email, role: role === 'owner' ? 'member' : role });
  assert.ok(invited.status === 'invited', JSON.stringify(invited));
  assert.equal((await acceptInvitation(services, person.accountId, invited.secret)).status, 'joined');
  await switchWorkspace(services, person.secret, { accountId: person.accountId, workspaceId: company.workspaceId });
  if (role === 'owner') {
    assert.equal((await changeMember(services, by, { accountId: person.accountId, role, managesBilling: true })).status, 'changed');
  }
  return person;
}

// ── Signing in ───────────────────────────────────────────────────────────────

test('the first visit makes an account with a personal workspace; the next finds it', async () => {
  const who = identity();
  const first = await visit(who);
  const person = await first.look();
  assert.deepEqual(person.workspace, { id: person.principal.workspaceId, name: 'Personal', kind: 'personal' });
  assert.deepEqual(person.principal, { workspaceId: person.workspace.id, actor: `account:${first.accountId}`, accountId: first.accountId, role: 'owner', managesBilling: true });

  const again = await visit({ ...who, email: 'New@Example.com', name: null });
  assert.equal(again.accountId, first.accountId);
  assert.notEqual(again.secret, first.secret);
  assert.equal((await again.look()).email, 'new@example.com');
});

test('two first visits at the same moment make one account', async () => {
  const who = identity();
  const visits = await Promise.all([visit(who), visit(who), visit(who)]);
  assert.equal(new Set(visits.map((one) => one.accountId)).size, 1);
});

test('the same address from another provider or person is another account', async () => {
  const who = identity();
  const first = await visit(who);
  assert.notEqual((await visit({ ...who, issuer: 'https://other.example' })).accountId, first.accountId);
  assert.notEqual((await visit({ ...who, subject: 'user_else' })).accountId, first.accountId);
});

test('two addresses that only look alike stay two', async () => {
  const company = await openCompany();
  const invited = await inviteMember(services, (await company.owner.look()).principal, { email: 'kate@example.com', role: 'member' });
  assert.ok(invited.status === 'invited');
  // The sign for the unit kelvin, which toLowerCase() makes a plain k.
  const other = await visit(identity({ email: '\u212Aate@example.com' }));
  assert.equal((await acceptInvitation(services, other.accountId, invited.secret)).status, 'refused');
  assert.equal((await inviteMember(services, (await company.owner.look()).principal, { email: other.email, role: 'member' })).status, 'invited');
});

test('an address that nobody confirmed lets nobody in', async () => {
  for (const changes of [{ isEmailVerified: false }, { email: '' }, { email: 'no address' }]) {
    const outcome = await signIn(services, identity(changes));
    assert.equal(outcome.status, 'refused', JSON.stringify(changes));
  }
});

test('a name that cannot be shown or stored is left out', async () => {
  for (const name of ['', ' ', '\u200b', 'a\0b']) {
    assert.equal((await (await visit(identity({ name }))).look()).name, null);
  }
});

// ── Sessions ─────────────────────────────────────────────────────────────────

test('a session ends by signing out, everywhere at once, after a week unused and after 30 days', async () => {
  const who = identity();
  const [one, two, three] = [await visit(who), await visit(who), await visit(who)];
  await endSession(services, one.secret);
  assert.equal(await findSignedIn(services, one.secret), null);
  assert.ok(await findSignedIn(services, two.secret));
  await endAllSessions(services, two.accountId);
  assert.equal(await findSignedIn(services, two.secret), null);
  assert.equal(await findSignedIn(services, three.secret), null);

  const unused = await visit(who);
  passDays(7.01);
  assert.equal(await findSignedIn(services, unused.secret), null);

  const used = await visit(who);
  for (let day = 6; day < 30; day += 6) {
    passDays(6);
    assert.ok(await findSignedIn(services, used.secret), `day ${day}`);
  }
  passDays(6);
  assert.equal(await findSignedIn(services, used.secret), null);
});

test('the database holds no session or invitation that could be used', async () => {
  const { owner } = await openCompany();
  const invited = await inviteMember(services, (await owner.look()).principal, { email: 'x@example.com', role: 'member' });
  assert.ok(invited.status === 'invited');
  const rows = await query<{ all: string }>(`SELECT (SELECT json_agg(s) FROM sessions s)::text || (SELECT json_agg(i) FROM workspace_invitations i)::text || (SELECT json_agg(e) FROM access_events e)::text AS all`);
  for (const secret of [owner.secret, invited.secret]) {
    assert.ok(!rows[0]?.all.includes(secret));
  }
  assert.equal(await findSignedIn(services, 'made up'), null);
});

test('nobody can switch to a workspace they do not belong to', async () => {
  const { workspaceId } = await openCompany();
  const stranger = await visit();
  const before = await stranger.look();
  assert.equal((await switchWorkspace(services, stranger.secret, { accountId: stranger.accountId, workspaceId })).status, 'refused');
  assert.deepEqual(await stranger.look(), before);
});

// ── Members ──────────────────────────────────────────────────────────────────

test('someone who is removed is in their own workspace from the next request on, and can come back', async () => {
  const company = await openCompany();
  const member = await join(company, 'member');
  assert.equal((await member.look()).principal.workspaceId, company.workspaceId);
  const byOwner = (await company.owner.look()).principal;
  assert.equal((await endMembership(services, byOwner, member.accountId)).status, 'ended');

  const after = await member.look();
  assert.equal(after.workspace.kind, 'personal');
  assert.deepEqual((await listWorkspaces(services, member.accountId)).map(({ kind }) => kind), ['personal']);
  const answer = await testDatabase.database.write((sql) => readActiveMembership(sql, { workspaceId: company.workspaceId, accountId: member.accountId }));
  assert.equal(answer, null);

  const invited = await inviteMember(services, byOwner, { email: member.email, role: 'admin' });
  assert.ok(invited.status === 'invited');
  assert.equal((await acceptInvitation(services, member.accountId, invited.secret)).status, 'joined');
  assert.deepEqual((await listWorkspaces(services, member.accountId)).map(({ role }) => role), ['owner', 'admin']);
});

test('who may do what: a member nothing, an admin nothing to owners or billing', async () => {
  const company = await openCompany();
  const admin = await join(company, 'admin');
  const member = await join(company, 'member');
  const [byAdmin, byMember, byOwner] = [(await admin.look()).principal, (await member.look()).principal, (await company.owner.look()).principal];
  const isRefused = async (work: Promise<{ status: string }>, what: string) => assert.equal((await work).status, 'refused', what);

  await isRefused(changeMember(services, byMember, { accountId: member.accountId, role: 'owner', managesBilling: false }), 'member makes themself owner');
  await isRefused(endMembership(services, byMember, admin.accountId), 'member removes admin');
  await isRefused(inviteMember(services, byMember, { email: 'x@example.com', role: 'member' }), 'member invites');
  assert.deepEqual(await listInvitations(services, byMember), []);

  await isRefused(changeMember(services, byAdmin, { accountId: admin.accountId, role: 'owner', managesBilling: false }), 'admin makes themself owner');
  await isRefused(changeMember(services, byAdmin, { accountId: company.owner.accountId, role: 'member', managesBilling: false }), 'admin demotes owner');
  await isRefused(changeMember(services, byAdmin, { accountId: admin.accountId, role: 'admin', managesBilling: true }), 'admin takes billing');
  await isRefused(endMembership(services, byAdmin, company.owner.accountId), 'admin removes owner');
  assert.equal((await changeMember(services, byAdmin, { accountId: member.accountId, role: 'admin', managesBilling: false })).status, 'changed');

  assert.equal((await changeMember(services, byOwner, { accountId: member.accountId, role: 'member', managesBilling: true })).status, 'changed');
  const billing = async (accountId: string) => mayManageBilling(await testDatabase.database.write((sql) => readActiveMembership(sql, { workspaceId: company.workspaceId, accountId })));
  assert.deepEqual([await billing(company.owner.accountId), await billing(admin.accountId), await billing(member.accountId)], [true, false, true]);
});

test('a principal of before does not count: the change asks the database again', async () => {
  const company = await openCompany();
  const admin = await join(company, 'admin');
  const early = (await admin.look()).principal;
  await endMembership(services, (await company.owner.look()).principal, admin.accountId);
  assert.equal((await inviteMember(services, early, { email: 'friend@example.com', role: 'admin' })).status, 'refused');
  assert.equal((await endMembership(services, early, admin.accountId)).status, 'refused');
});

test('nobody reaches into another workspace', async () => {
  const [one, other] = [await openCompany(), await openCompany()];
  const member = await join(other, 'member');
  const byOne = (await one.owner.look()).principal;
  assert.equal((await changeMember(services, byOne, { accountId: member.accountId, role: 'admin', managesBilling: false })).status, 'refused');
  assert.equal((await endMembership(services, byOne, member.accountId)).status, 'refused');
  // A principal that names the other workspace is not enough either.
  assert.equal((await endMembership(services, { ...byOne, workspaceId: other.workspaceId }, member.accountId)).status, 'refused');
  const invited = await inviteMember(services, (await other.owner.look()).principal, { email: 'x@example.com', role: 'member' });
  assert.ok(invited.status === 'invited');
  assert.equal((await revokeInvitation(services, byOne, invited.invitationId)).status, 'refused');
  assert.deepEqual((await listMembers(services, byOne)).map(({ accountId }) => accountId), [one.owner.accountId]);
});

test('invitations end when the one who sent them leaves, is removed or may not invite any more', async () => {
  const company = await openCompany();
  const byOwner = (await company.owner.look()).principal;
  const ways: ((admin: Visitor) => Promise<{ status: string }>)[] = [
    async (admin) => endMembership(services, byOwner, admin.accountId),
    async (admin) => endMembership(services, (await admin.look()).principal, admin.accountId),
    async (admin) => changeMember(services, byOwner, { accountId: admin.accountId, role: 'member', managesBilling: false }),
  ];
  for (const loseTheRight of ways) {
    const admin = await join(company, 'admin');
    const secondSelf = await visit();
    const invited = await inviteMember(services, (await admin.look()).principal, { email: secondSelf.email, role: 'admin' });
    assert.ok(invited.status === 'invited');
    const kept = await inviteMember(services, byOwner, { email: `kept-${admin.email}`, role: 'member' });
    assert.ok(kept.status === 'invited');
    assert.match((await loseTheRight(admin)).status, /^(ended|changed)$/);
    assert.equal((await acceptInvitation(services, secondSelf.accountId, invited.secret)).status, 'refused');
    assert.ok((await listInvitations(services, byOwner)).some(({ id }) => id === kept.invitationId));
  }
});

test('changing a member and that member signing in or working do not wait for each other in a circle', async () => {
  const company = await openCompany();
  const byOwner = (await company.owner.look()).principal;
  const who = identity();
  const member = await visit(who);
  const invited = await inviteMember(services, byOwner, { email: who.email, role: 'member' });
  assert.ok(invited.status === 'invited');
  await acceptInvitation(services, member.accountId, invited.secret);
  // Every run of a transaction is counted: one that PostgreSQL ended is run again without a word.
  let runs = 0;
  const counting: AccountServices = { ...services, database: { ...services.database, write: (work) => services.database.write((sql) => { runs += 1; return work(sql); }) } };
  // As another part of the product does it: look the person up, then add a row of its own.
  const work = () => counting.database.write(async (sql) => {
    await readActiveMembership(sql, { workspaceId: company.workspaceId, accountId: member.accountId });
    await sql.query(`INSERT INTO access_events (workspace_id, actor_account_id, action, created_at) VALUES ($1, $2, 'signed_in', $3)`, [company.workspaceId, member.accountId, now]);
  });
  const rounds = 20;
  for (let round = 0; round < rounds; round += 1) {
    const change = () => changeMember(counting, byOwner, { accountId: member.accountId, role: round % 2 === 0 ? 'admin' : 'member', managesBilling: false });
    await Promise.all([change(), signIn(counting, who), work(), change(), signIn(counting, who), work()]);
  }
  assert.equal(runs, rounds * 6);
});

test('a workspace always keeps an owner, also when two leave at once', async () => {
  const company = await openCompany();
  const byOwner = (await company.owner.look()).principal;
  assert.equal((await endMembership(services, byOwner, company.owner.accountId)).status, 'refused');
  assert.equal((await changeMember(services, byOwner, { accountId: company.owner.accountId, role: 'admin', managesBilling: true })).status, 'refused');
  for (let round = 0; round < 5; round += 1) {
    const second = await join(company, 'owner');
    const bySecond = (await second.look()).principal;
    const outcomes = await Promise.all([endMembership(services, byOwner, second.accountId), endMembership(services, bySecond, company.owner.accountId)]);
    assert.deepEqual(outcomes.map(({ status }) => status).sort(), ['ended', 'refused']);
    const [left] = await listMembers(services, byOwner);
    assert.equal(left?.role, 'owner');
    if (left.accountId !== company.owner.accountId) {
      return;
    }
  }
});

test('a personal workspace takes nobody in and nobody can leave it', async () => {
  const person = await visit();
  const { principal } = await person.look();
  assert.equal((await inviteMember(services, principal, { email: 'x@example.com', role: 'member' })).status, 'refused');
  assert.equal((await endMembership(services, principal, person.accountId)).status, 'refused');
});

test('a company needs a name that can be seen, and one person has 20 at most', async () => {
  const person = await visit();
  const { principal } = await person.look();
  for (const name of ['', '\u200b', 'x'.repeat(101), 'a\0']) {
    assert.equal((await createCompany(services, principal, name)).status, 'refused');
  }
  const made = await Promise.all(Array.from({ length: 22 }, () => createCompany(services, principal, 'Same')));
  assert.equal(made.filter(({ status }) => status === 'created').length, 20);
});

// ── Invitations ──────────────────────────────────────────────────────────────

test('an invitation works once, only for its address, and not after a week or when taken back', async () => {
  const company = await openCompany();
  const by = (await company.owner.look()).principal;
  const invited = await visit();
  const stranger = await visit();
  const invite = async () => {
    const outcome = await inviteMember(services, by, { email: ` ${invited.email.toUpperCase()} `, role: 'member' });
    assert.ok(outcome.status === 'invited', JSON.stringify(outcome));
    return outcome;
  };
  const accept = async (who: Visitor, secret: string) => (await acceptInvitation(services, who.accountId, secret)).status;

  const replaced = await invite();
  const revoked = await invite();
  assert.equal(await accept(invited, replaced.secret), 'refused');
  assert.deepEqual((await listInvitations(services, by)).map(({ id }) => id), [revoked.invitationId]);
  assert.equal((await revokeInvitation(services, by, revoked.invitationId)).status, 'revoked');
  assert.equal(await accept(invited, revoked.secret), 'refused');

  const late = await invite();
  passDays(7);
  assert.equal(await accept(invited, late.secret), 'refused');

  const good = await invite();
  assert.equal(await accept(stranger, good.secret), 'refused');
  assert.deepEqual(await Promise.all([accept(invited, good.secret), accept(invited, good.secret)]), ['joined', 'joined']);
  assert.equal(await accept(stranger, good.secret), 'refused');
  assert.equal((await inviteMember(services, by, { email: invited.email, role: 'admin' })).status, 'refused');
  // The link is used up: it does not bring back someone who was removed.
  await endMembership(services, by, invited.accountId);
  assert.equal(await accept(invited, good.secret), 'refused');
});

test('the mail goes with the invitation or not at all, and nobody sends more than 50 a day', async () => {
  const { owner } = await openCompany();
  const by = (await owner.look()).principal;
  const failure = new Error('no mail');
  await assert.rejects(inviteMember(services, by, { email: 'x@example.com', role: 'member' }, () => Promise.reject(failure)), failure);
  assert.deepEqual(await listInvitations(services, by), []);

  const sent: string[] = [];
  for (let count = 0; count < 50; count += 1) {
    const outcome = await inviteMember(services, by, { email: `p${count}@example.com`, role: 'member' }, async (_sql, { to, workspaceName, invitedBy }) => void sent.push(`${to} ${workspaceName} ${invitedBy}`));
    assert.equal(outcome.status, 'invited');
  }
  assert.equal(sent[49], `p49@example.com Acme ${owner.email}`);
  assert.equal((await inviteMember(services, by, { email: 'more@example.com', role: 'member' })).status, 'refused');
});

// ── What the tables themselves refuse ────────────────────────────────────────

test('an account is erased by emptying it, never by deleting its row', async () => {
  const person = await visit();
  await assert.rejects(query('DELETE FROM accounts WHERE id = $1', [person.accountId]), { constraint: 'never_deleted' });
  await query('UPDATE accounts SET email = NULL, name = NULL, erased_at = now() WHERE id = $1', [person.accountId]);
  assert.equal(await findSignedIn(services, person.secret), null);
  const [who] = await query<{ issuer: string; subject: string }>('SELECT issuer, subject FROM account_identities WHERE account_id = $1', [person.accountId]);
  assert.equal((await signIn(services, identity(who))).status, 'refused');
});

test('the record of changes has ids and no addresses', async () => {
  const company = await openCompany();
  const member = await join(company, 'member');
  await endMembership(services, (await member.look()).principal, member.accountId);
  const events = await query<{ action: string; row: string }>('SELECT action, row_to_json(e)::text AS row FROM access_events e WHERE workspace_id = $1 ORDER BY id', [company.workspaceId]);
  assert.deepEqual(events.map(({ action }) => action), ['workspace_created', 'member_invited', 'member_joined', 'member_left']);
  assert.ok(events.every(({ row }) => !row.includes('@')));
  await assert.rejects(query(`UPDATE access_events SET action = 'x'`), { constraint: 'never_changes' });
});
