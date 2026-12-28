// The sentences of the page "Account" that depend on something.
import type { AccountView, MemberView } from '../../server/accounts/account-types.ts';

type Role = MemberView['role'];

export const ROLE_NAMES: Record<Role, string> = { owner: 'Owner', admin: 'Admin', member: 'Member' };

export function whoLine({ you, workspace }: AccountView): string {
  const person = you.name === null ? you.email : `${you.name} (${you.email})`;
  const place = workspace.kind === 'personal' ? 'your personal workspace' : `“${workspace.name}” as ${ROLE_NAMES[you.role].toLowerCase()}`;
  return `Signed in as ${person}, in ${place}.`;
}

export function memberLine({ role, managesBilling, isYou }: MemberView): string {
  const parts = [ROLE_NAMES[role], managesBilling && role !== 'owner' ? 'manages billing' : '', isYou ? 'you' : ''];
  return parts.filter((part) => part !== '').join(' · ');
}

export interface MemberRights {
  // The roles this person can be given now, their own among them. Empty when it is not yours to change.
  roles: Role[];
  billing: boolean;
  remove: boolean;
}

// What the page offers. The server decides again; see packages/server/src/accounts/members.ts.
export function rightsOver(member: MemberView, yourRole: Role): MemberRights {
  const mayTouch = yourRole === 'owner' || (yourRole === 'admin' && member.role !== 'owner');
  const roles: Role[] = yourRole === 'owner' ? ['owner', 'admin', 'member'] : ['admin', 'member'];
  return {
    roles: mayTouch ? roles : [],
    billing: yourRole === 'owner' && member.role !== 'owner',
    remove: member.isYou || mayTouch,
  };
}

export function invitationLine(role: 'admin' | 'member', expiresAt: string, timeZone?: string): string {
  const day = new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short', timeZone }).format(new Date(expiresAt));
  return `Invited as ${ROLE_NAMES[role].toLowerCase()} · until ${day}`;
}
