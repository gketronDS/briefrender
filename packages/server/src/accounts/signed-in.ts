// A person who signed in, as the rest of the server sees them.
import type { Principal } from '../ports.ts';

// An owner may do everything, and is the only one who makes owners. An admin invites and removes
// people. A member works on the videos.
export type Role = 'owner' | 'admin' | 'member';
export type WorkspaceKind = 'personal' | 'company';

// True when the request came in. A change that matters asks again in its own transaction, with
// readActiveMembership (membership.ts): the person may have been removed meanwhile.
export interface SignedInPrincipal extends Principal {
  accountId: string;
  role: Role;
  managesBilling: boolean;
}

export interface SignedInPerson {
  principal: SignedInPrincipal;
  email: string;
  // Null when the provider knows none.
  name: string | null;
  workspace: { id: string; name: string; kind: WorkspaceKind };
}

// What saved versions and receipts keep as "who did it". An id, so nothing has to be erased there.
export function actorOf(accountId: string): string {
  return `account:${accountId}`;
}
