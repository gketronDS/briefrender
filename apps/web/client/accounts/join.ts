// The page behind an invitation's link. The secret stands behind '#' in the address, so no server on
// the way sees it. Signing in leads away from this page and back; meanwhile this tab keeps it.
import { findElement } from '../../../script-editor/page/make-element.ts';
import { askToJoin, readAccount } from './account-calls.ts';

const KEPT_AS = 'briefrender-invitation';
const problem = findElement('problem', HTMLElement);
const joinButton = findElement('join', HTMLButtonElement);
const signInLink = findElement('sign-in', HTMLElement);
const homeLink = findElement('home', HTMLElement);

function show(sentence: string): void {
  problem.textContent = sentence;
  problem.hidden = false;
  homeLink.hidden = false;
}

const linked = window.location.hash.slice(1);
if (linked !== '') {
  sessionStorage.setItem(KEPT_AS, linked);
  // Out of the address bar and the browser's history.
  window.history.replaceState(null, '', '/join');
}
const secret = sessionStorage.getItem(KEPT_AS) ?? '';

// Asked for by a press and not at once: a link alone must not move anyone into a workspace.
joinButton.addEventListener('click', async () => {
  joinButton.disabled = true;
  problem.hidden = true;
  const { reply } = await askToJoin(secret);
  if (reply.ok) {
    sessionStorage.removeItem(KEPT_AS);
    window.location.assign('/');
    return;
  }
  joinButton.disabled = false;
  show(reply.messages.join(' '));
});

if (secret === '') {
  show('This link is not complete. Open it again from your invitation.');
} else {
  const { status, reply } = await readAccount();
  if (reply.ok) {
    findElement('intro', HTMLElement).textContent = `Someone invited you to work on their videos with them. You are signed in as ${reply.view.you.email}.`;
    joinButton.hidden = false;
  } else if (status === 401) {
    signInLink.hidden = false;
  } else {
    show(reply.messages.join(' '));
  }
}
