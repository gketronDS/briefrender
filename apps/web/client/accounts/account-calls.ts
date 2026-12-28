// Every request of the pages "Account" and "Join". A request never throws: whatever goes wrong
// comes back as a refusal with sentences to show.
import type { Refusal } from '../../../script-editor/script-types.ts';
import type { AccountReply, DoneReply, InviteReply } from '../../server/accounts/account-types.ts';

// The status is for the page "Join", which has to tell "signed out" from other refusals.
export type Asked<Reply> = { status: number; reply: Reply | Refusal };

async function ask<Reply>(address: string, options: RequestInit = {}): Promise<Asked<Reply>> {
  try {
    const response = await fetch(address, options);
    return { status: response.status, reply: (await response.json()) as Reply | Refusal };
  } catch {
    return { status: 0, reply: { ok: false, reason: 'no_answer', messages: ['Briefrender does not answer. Check your connection and try again.'] } };
  }
}

function send<Reply>(address: string, body: object): Promise<Asked<Reply>> {
  return ask<Reply>(address, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
}

export async function readAccount(): Promise<Asked<AccountReply>> {
  return ask<AccountReply>('/api/account');
}

export async function askForChange(name: 'company' | 'switch' | 'take-back' | 'member' | 'remove', body: object): Promise<DoneReply> {
  return (await send<DoneReply>(`/api/account/${name}`, body)).reply;
}

export async function askToInvite(workspaceId: string, email: string, role: string): Promise<InviteReply> {
  return (await send<InviteReply>('/api/account/invite', { workspaceId, email, role })).reply;
}

export function askToJoin(secret: string): Promise<Asked<DoneReply>> {
  return send<DoneReply>('/api/account/join', { secret });
}

export async function askToSignOut(isEverywhere: boolean): Promise<DoneReply> {
  return (await send<DoneReply>(isEverywhere ? '/api/sign-out-everywhere' : '/api/sign-out', {})).reply;
}
