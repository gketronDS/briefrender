// What a signed-in person can ask about their account and workspace, under /api/account. Who may do
// what is decided in packages/server/src/accounts, in the transaction of each change.
import type { IncomingMessage, ServerResponse } from 'node:http';
import { z } from 'zod';
import type { AccountRefusal, AccountServices } from '../../../../packages/server/src/accounts/account-services.ts';
import { acceptInvitation, inviteMember, listInvitations, revokeInvitation } from '../../../../packages/server/src/accounts/invitations.ts';
import type { InvitationMessage } from '../../../../packages/server/src/accounts/invitations.ts';
import { changeMember, createCompany, endMembership, listMembers, listWorkspaces } from '../../../../packages/server/src/accounts/members.ts';
import { switchWorkspace } from '../../../../packages/server/src/accounts/sessions.ts';
import type { SignedInPerson } from '../../../../packages/server/src/accounts/signed-in.ts';
import type { SqlRunner } from '../../../../packages/server/src/db/database.ts';
import { mediaTypeOf, readJsonBody } from '../../../script-editor/request-guard.ts';
import { sendJson, sendRefusal } from '../../../script-editor/server.ts';
import type { AccountView, InviteReply } from './account-types.ts';

// Puts the mail with the link into the same transaction as the invitation.
export type SendInvitation = (sql: SqlRunner, message: Omit<InvitationMessage, 'secret'> & { link: string }) => Promise<void>;

export interface AccountRequestOptions {
  services: AccountServices;
  // Such as 'https://app.example.com'.
  origin: string;
  // Left out, the page shows the link, for the person to send.
  sendInvitation?: SendInvitation | undefined;
}

export interface SignedInRequest {
  person: SignedInPerson;
  sessionSecret: string;
}

const role = z.enum(['owner', 'admin', 'member']);
const companyBody = z.strictObject({ name: z.string().max(1_000) });
const workspaceBody = z.strictObject({ workspaceId: z.uuid() });
const inviteBody = z.strictObject({ workspaceId: z.uuid(), email: z.string().max(1_000), role: z.enum(['admin', 'member']) });
const invitationBody = z.strictObject({ workspaceId: z.uuid(), invitationId: z.uuid() });
const memberBody = z.strictObject({ workspaceId: z.uuid(), accountId: z.uuid(), role, managesBilling: z.boolean() });
const personBody = z.strictObject({ workspaceId: z.uuid(), accountId: z.uuid() });
const joinBody = z.strictObject({ secret: z.string().max(200) });

type Outcome = AccountRefusal | { status: string; reply?: object };
type Change = (asked: SignedInRequest, body: unknown) => Promise<Outcome>;

// A body of another form is a mistake in the page, or no page at all.
const NOT_UNDERSTOOD: AccountRefusal = { status: 'refused', message: 'The app did not understand this request. Reload the page and try again.' };

const MOVED_ON: AccountRefusal = { status: 'refused', message: 'You have moved to another workspace in the meantime, so nothing was done. Look at the page again.' };

function change<Body>(form: z.ZodType<Body>, work: (asked: SignedInRequest, body: Body) => Promise<Outcome>): Change {
  return async (asked, body) => {
    const read = form.safeParse(body);
    return read.success ? work(asked, read.data) : NOT_UNDERSTOOD;
  };
}

// For a change to the people of a workspace. The page says which one it shows: another tab of the
// same browser may have moved on to another workspace, and then this change is not meant for that one.
function changeHere<Body extends { workspaceId: string }>(form: z.ZodType<Body>, work: (asked: SignedInRequest, body: Body) => Promise<Outcome>): Change {
  return change(form, async (asked, body) => (body.workspaceId === asked.person.principal.workspaceId ? work(asked, body) : MOVED_ON));
}

export interface AccountRequests {
  // False when the address is none of its own.
  answer(request: IncomingMessage, response: ServerResponse, path: string, asked: SignedInRequest): Promise<boolean>;
}

export function createAccountRequests({ services, origin, sendInvitation }: AccountRequestOptions): AccountRequests {
  // The secret stands behind '#', which a browser never sends: so it is in no log of a server.
  const linkOf = (secret: string) => `${origin}/join#${secret}`;

  // This browser goes on in a workspace the person has just come into.
  function moveInto(workspaceId: string, { person, sessionSecret }: SignedInRequest): Promise<Outcome> {
    return switchWorkspace(services, sessionSecret, { accountId: person.principal.accountId, workspaceId });
  }

  async function invite({ person }: SignedInRequest, wanted: z.infer<typeof inviteBody>): Promise<Outcome> {
    const announce = sendInvitation === undefined ? undefined : async (sql: SqlRunner, { secret, ...message }: InvitationMessage) => sendInvitation(sql, { ...message, link: linkOf(secret) });
    const outcome = await inviteMember(services, person.principal, wanted, announce);
    if (outcome.status === 'refused') {
      return outcome;
    }
    const reply: InviteReply = { ok: true, link: sendInvitation === undefined ? linkOf(outcome.secret) : null };
    return { status: 'invited', reply };
  }

  const changes: ReadonlyMap<string, Change> = new Map([
    ['/api/account/company', change(companyBody, async (asked, { name }) => {
      const made = await createCompany(services, asked.person.principal, name);
      return made.status === 'refused' ? made : moveInto(made.workspaceId, asked);
    })],
    ['/api/account/switch', change(workspaceBody, (asked, { workspaceId }) => moveInto(workspaceId, asked))],
    ['/api/account/invite', changeHere(inviteBody, invite)],
    ['/api/account/take-back', changeHere(invitationBody, ({ person }, { invitationId }) => revokeInvitation(services, person.principal, invitationId))],
    ['/api/account/member', changeHere(memberBody, ({ person }, wanted) => changeMember(services, person.principal, wanted))],
    ['/api/account/remove', changeHere(personBody, ({ person }, { accountId }) => endMembership(services, person.principal, accountId))],
    ['/api/account/join', change(joinBody, async (asked, { secret }) => {
      const joined = await acceptInvitation(services, asked.person.principal.accountId, secret);
      return joined.status === 'refused' ? joined : moveInto(joined.workspaceId, asked);
    })],
  ]);

  async function readView({ principal, email, name, workspace }: SignedInPerson): Promise<AccountView> {
    const [workspaces, members, invitations] = await Promise.all([
      listWorkspaces(services, principal.accountId),
      listMembers(services, principal),
      listInvitations(services, principal),
    ]);
    return {
      you: { accountId: principal.accountId, email, name, role: principal.role },
      workspace,
      workspaces: workspaces.map((one) => ({ id: one.id, name: one.name, role: one.role })),
      members: members.map((member) => ({ ...member, isYou: member.accountId === principal.accountId })),
      invitations: invitations.map((one) => ({ ...one, expiresAt: one.expiresAt.toISOString() })),
    };
  }

  async function answer(request: IncomingMessage, response: ServerResponse, path: string, asked: SignedInRequest): Promise<boolean> {
    if (path === '/api/account' && request.method === 'GET') {
      sendJson(response, 200, { ok: true, view: await readView(asked.person) });
      return true;
    }
    const work = request.method === 'POST' ? changes.get(path) : undefined;
    if (work === undefined) {
      return false;
    }
    // A form of another site cannot send JSON. That it comes from this app was checked before.
    if (mediaTypeOf(request) !== 'application/json') {
      sendRefusal(response, 415, 'The request must be JSON.');
      return true;
    }
    const body = await readJsonBody(request);
    if ('status' in body) {
      sendRefusal(response, body.status, body.message);
      return true;
    }
    const outcome = await work(asked, body.value);
    if ('message' in outcome) {
      sendRefusal(response, 422, outcome.message);
    } else {
      sendJson(response, 200, ('reply' in outcome && outcome.reply) || { ok: true });
    }
    return true;
  }
  return { answer };
}
