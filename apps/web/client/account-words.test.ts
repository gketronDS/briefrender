import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { AccountView, MemberView } from '../server/accounts/account-types.ts';
import { invitationLine, memberLine, rightsOver, whoLine } from './accounts/account-words.ts';

const member: MemberView = { accountId: '1', email: 'ada@example.com', name: null, role: 'member', managesBilling: false, isYou: false };
const view: AccountView = {
  you: { accountId: '1', email: 'ada@example.com', name: null, role: 'owner' },
  workspace: { id: '2', name: 'Personal', kind: 'personal' },
  workspaces: [], members: [], invitations: [],
};

test('the page says who is signed in and where', () => {
  assert.equal(whoLine(view), 'Signed in as ada@example.com, in your personal workspace.');
  const inCompany: AccountView = { ...view, you: { ...view.you, name: 'Ada', role: 'admin' }, workspace: { id: '3', name: 'Acme', kind: 'company' } };
  assert.equal(whoLine(inCompany), 'Signed in as Ada (ada@example.com), in “Acme” as admin.');
});

test('a member line says billing only where it is not a matter of course', () => {
  assert.equal(memberLine({ ...member, managesBilling: true }), 'Member · manages billing');
  assert.equal(memberLine({ ...member, role: 'owner', managesBilling: true, isYou: true }), 'Owner · you');
});

test('the page offers what the server would allow', () => {
  const owner: MemberView = { ...member, role: 'owner', managesBilling: true };
  assert.deepEqual(rightsOver(member, 'owner'), { roles: ['owner', 'admin', 'member'], billing: true, remove: true });
  assert.deepEqual(rightsOver(owner, 'owner'), { roles: ['owner', 'admin', 'member'], billing: false, remove: true });
  assert.deepEqual(rightsOver(member, 'admin'), { roles: ['admin', 'member'], billing: false, remove: true });
  assert.deepEqual(rightsOver(owner, 'admin'), { roles: [], billing: false, remove: false });
  assert.deepEqual(rightsOver(member, 'member'), { roles: [], billing: false, remove: false });
  assert.deepEqual(rightsOver({ ...member, isYou: true }, 'member'), { roles: [], billing: false, remove: true });
});

test('an invitation says as what and until when', () => {
  assert.equal(invitationLine('admin', '2026-03-08T12:00:00Z', 'UTC'), 'Invited as admin · until 8 Mar');
});
