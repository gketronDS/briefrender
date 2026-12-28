// The rows of the page "Account": members, invitations and workspaces.
import { makeElement } from '../../../script-editor/page/make-element.ts';
import type { AccountView, MemberView } from '../../server/accounts/account-types.ts';
import { invitationLine, memberLine, rightsOver, ROLE_NAMES } from './account-words.ts';

// Each asks the server and shows the page again.
export interface RowActions {
  change(member: { accountId: string; role: MemberView['role']; managesBilling: boolean }): void;
  remove(member: MemberView): void;
  takeBack(invitationId: string): void;
  goTo(workspaceId: string): void;
}

function makeRow(first: string, second: string): HTMLLIElement {
  const row = makeElement('li');
  const words = makeElement('div', 'words');
  words.append(makeElement('p', '', first), makeElement('p', '', second));
  row.append(words);
  return row;
}

function makeQuietButton(words: string, label: string, press: () => void): HTMLButtonElement {
  const button = makeElement('button', 'quiet-button', words);
  button.type = 'button';
  // Several buttons say the same; for a screen reader each says for whom.
  button.setAttribute('aria-label', label);
  button.addEventListener('click', press);
  return button;
}

function makeRoleChoice(member: MemberView, roles: MemberView['role'][], actions: RowActions): HTMLSelectElement {
  const choice = makeElement('select');
  choice.setAttribute('aria-label', `Role of ${member.email}`);
  for (const role of roles) {
    const option = makeElement('option', '', ROLE_NAMES[role]);
    option.value = role;
    option.selected = role === member.role;
    choice.append(option);
  }
  choice.addEventListener('change', () => {
    const role = roles.find((one) => one === choice.value) ?? member.role;
    // An owner always manages billing. Whoever stops being one does not keep it by accident.
    actions.change({ accountId: member.accountId, role, managesBilling: member.role !== 'owner' && member.managesBilling });
  });
  return choice;
}

function makeBillingChoice(member: MemberView, actions: RowActions): HTMLLabelElement {
  const label = makeElement('label', 'check');
  const box = makeElement('input');
  box.type = 'checkbox';
  box.checked = member.managesBilling;
  box.addEventListener('change', () => actions.change({ accountId: member.accountId, role: member.role, managesBilling: box.checked }));
  label.append(box, 'Manages billing');
  return label;
}

export function makeMemberRow(member: MemberView, view: AccountView, actions: RowActions): HTMLLIElement {
  const row = makeRow(member.name === null ? member.email : `${member.name} · ${member.email}`, memberLine(member));
  if (view.workspace.kind === 'personal') {
    return row;
  }
  const rights = rightsOver(member, view.you.role);
  if (rights.billing) {
    row.append(makeBillingChoice(member, actions));
  }
  if (rights.roles.length > 0) {
    row.append(makeRoleChoice(member, rights.roles, actions));
  }
  if (rights.remove) {
    row.append(makeQuietButton(member.isYou ? 'Leave' : 'Remove', member.isYou ? 'Leave this workspace' : `Remove ${member.email}`, () => actions.remove(member)));
  }
  return row;
}

export function makeInvitationRow({ id, email, role, expiresAt }: AccountView['invitations'][number], actions: RowActions): HTMLLIElement {
  const row = makeRow(email, invitationLine(role, expiresAt));
  row.append(makeQuietButton('Take back', `Take back the invitation of ${email}`, () => actions.takeBack(id)));
  return row;
}

export function makeWorkspaceRow({ id, name, role }: AccountView['workspaces'][number], currentId: string, actions: RowActions): HTMLLIElement {
  const isCurrent = id === currentId;
  const row = makeRow(name, isCurrent ? `${ROLE_NAMES[role]} · you are here` : ROLE_NAMES[role]);
  if (!isCurrent) {
    row.append(makeQuietButton('Go there', `Go to ${name}`, () => actions.goTo(id)));
  }
  return row;
}
