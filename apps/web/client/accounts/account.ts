// The page "Account": who is signed in, their workspaces, and the people of the current one.
import { findElement } from '../../../script-editor/page/make-element.ts';
import type { AccountView, DoneReply, MemberView } from '../../server/accounts/account-types.ts';
import { askForChange, askToInvite, askToSignOut, readAccount } from './account-calls.ts';
import { whoLine } from './account-words.ts';
import { makeInvitationRow, makeMemberRow, makeWorkspaceRow } from './member-list.ts';
import type { RowActions } from './member-list.ts';

const who = findElement('who', HTMLElement);
const problem = findElement('problem', HTMLElement);
const main = document.querySelector('main') ?? document.body;
const companyName = findElement('company-name', HTMLInputElement);
const inviteEmail = findElement('invite-email', HTMLInputElement);
const inviteRole = findElement('invite-role', HTMLSelectElement);
const invited = findElement('invited', HTMLElement);
const invitedLink = findElement('invited-link', HTMLInputElement);

// The workspace this page shows. Another tab can have moved on to another one.
let shownWorkspaceId = '';

function showProblem(messages: string[]): void {
  problem.textContent = messages.join(' ');
  problem.hidden = messages.length === 0;
  if (messages.length > 0) {
    problem.focus();
  }
}

const actions: RowActions = {
  change: (member) => void changeAndShow(() => askForChange('member', { workspaceId: shownWorkspaceId, ...member })),
  remove: (member) => void removeOrLeave(member),
  takeBack: (invitationId) => void changeAndShow(() => askForChange('take-back', { workspaceId: shownWorkspaceId, invitationId })),
  goTo: (workspaceId) => void changeAndGoHome(() => askForChange('switch', { workspaceId })),
};

function show(view: AccountView): void {
  shownWorkspaceId = view.workspace.id;
  who.textContent = whoLine(view);
  findElement('workspace-list', HTMLElement).replaceChildren(...view.workspaces.map((one) => makeWorkspaceRow(one, view.workspace.id, actions)));
  findElement('members-title', HTMLElement).textContent = `Members of “${view.workspace.name}”`;
  findElement('member-list', HTMLElement).replaceChildren(...view.members.map((member) => makeMemberRow(member, view, actions)));
  findElement('invitation-list', HTMLElement).replaceChildren(...view.invitations.map((one) => makeInvitationRow(one, actions)));
  findElement('workspaces', HTMLElement).hidden = false;
  // Nobody else can be in a personal workspace.
  findElement('members', HTMLElement).hidden = view.workspace.kind === 'personal';
  findElement('invite', HTMLElement).hidden = view.you.role === 'member';
  findElement('leaving', HTMLElement).hidden = false;
}

async function readAndShow(): Promise<void> {
  const { status, reply } = await readAccount();
  if (reply.ok) {
    show(reply.view);
  } else if (status === 401) {
    window.location.assign('/sign-in?to=/account');
  } else {
    who.textContent = '';
    showProblem(reply.messages);
  }
}

// One change at a time: while one is under way the page takes no other.
async function change<Reply extends DoneReply>(work: () => Promise<Reply>): Promise<Reply> {
  main.inert = true;
  try {
    const reply = await work();
    showProblem([]);
    if (!reply.ok) {
      main.inert = false;
      showProblem(reply.messages);
    }
    return reply;
  } finally {
    main.inert = false;
  }
}

// Shown again also after a refusal: a choice that was refused must not stay on the page.
async function changeAndShow<Reply extends DoneReply>(work: () => Promise<Reply>): Promise<Reply> {
  const reply = await change(work);
  await readAndShow();
  return reply;
}

async function changeAndGoHome(work: () => Promise<DoneReply>): Promise<void> {
  if ((await change(work)).ok) {
    window.location.assign('/');
  }
}

async function removeOrLeave(member: MemberView): Promise<void> {
  const question = member.isYou
    ? 'Leave this workspace? Your work stays in it, and you can come back only when you are invited again.'
    : `Remove ${member.email}? Their work stays in the workspace.`;
  if (window.confirm(question)) {
    await changeAndShow(() => askForChange('remove', { workspaceId: shownWorkspaceId, accountId: member.accountId }));
  }
}

async function signOut(isEverywhere: boolean): Promise<void> {
  if ((await change(() => askToSignOut(isEverywhere))).ok) {
    window.location.assign('/sign-in');
  }
}

findElement('new-company', HTMLFormElement).addEventListener('submit', (event) => {
  event.preventDefault();
  void changeAndGoHome(() => askForChange('company', { name: companyName.value }));
});

findElement('invite-form', HTMLFormElement).addEventListener('submit', async (event) => {
  event.preventDefault();
  invited.hidden = true;
  const email = inviteEmail.value.trim();
  const reply = await changeAndShow(() => askToInvite(shownWorkspaceId, email, inviteRole.value));
  if (!reply.ok) {
    return;
  }
  inviteEmail.value = '';
  const isMailed = reply.link === null;
  findElement('invited-words', HTMLElement).textContent = isMailed
    ? `An invitation is on its way to ${email}.`
    : `Send this link to ${email}. It is shown only now, works for 7 days, and only for this address.`;
  invitedLink.value = reply.link ?? '';
  invitedLink.hidden = isMailed;
  invited.hidden = false;
});
invitedLink.addEventListener('focus', () => invitedLink.select());

findElement('sign-out', HTMLButtonElement).addEventListener('click', () => void signOut(false));
findElement('sign-out-everywhere', HTMLButtonElement).addEventListener('click', () => void signOut(true));

// A browser can bring back a page as it was, also after signing out.
window.addEventListener('pageshow', (event) => {
  if (event.persisted) {
    window.location.reload();
  }
});

await readAndShow();
