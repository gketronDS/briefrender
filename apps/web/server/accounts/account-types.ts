// What the pages "Account" and "Join" and the server send each other.
import type { Refusal } from '../../../script-editor/script-types.ts';

type Role = 'owner' | 'admin' | 'member';

export interface MemberView {
  accountId: string;
  email: string;
  name: string | null;
  role: Role;
  managesBilling: boolean;
  isYou: boolean;
}

export interface AccountView {
  you: { accountId: string; email: string; name: string | null; role: Role };
  workspace: { id: string; name: string; kind: 'personal' | 'company' };
  workspaces: { id: string; name: string; role: Role }[];
  members: MemberView[];
  // Empty for someone who may not invite. `expiresAt` is an ISO 8601 time.
  invitations: { id: string; email: string; role: 'admin' | 'member'; expiresAt: string }[];
}

export type AccountReply = { ok: true; view: AccountView } | Refusal;
// `link` is shown once; the server cannot say it again. Null when it was sent by mail.
export type InviteReply = { ok: true; link: string | null } | Refusal;
export type DoneReply = { ok: true } | Refusal;
