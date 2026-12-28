// The pages "Sign in", "Join" and "Account", under a fixed list of names; see list-page-files.ts.
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadScript } from '../../../script-editor/page-files.ts';
import type { PageFile } from '../../../script-editor/page-files.ts';

const PAGES_FOLDER = fileURLToPath(new URL('../../client/accounts/', import.meta.url));
const SCRIPTS = ['account.ts', 'account-calls.ts', 'account-words.ts', 'join.ts', 'member-list.ts'];
const START_PLACE = '{{start}}';
const PROBLEM_PLACE = '{{problem}}';

export interface AccountPages {
  // By address: styles and scripts.
  files: ReadonlyMap<string, PageFile>;
  account: PageFile;
  join: PageFile;
  // `startAddress` begins a sign-in. `problem` is one of our own sentences, or null.
  signIn(startAddress: string, problem: string | null): PageFile;
}

export function escapeHtml(text: string): string {
  return text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;');
}

async function loadHtml(name: string): Promise<{ contentType: string; content: string }> {
  return { contentType: 'text/html; charset=utf-8', content: await readFile(join(PAGES_FOLDER, name), 'utf8') };
}

export async function loadAccountPages(): Promise<AccountPages> {
  const files = new Map<string, PageFile>();
  files.set('/app/accounts/accounts.css', { contentType: 'text/css; charset=utf-8', content: await readFile(join(PAGES_FOLDER, 'accounts.css')) });
  for (const name of SCRIPTS) {
    files.set(`/app/accounts/${name}`, await loadScript(join(PAGES_FOLDER, name)));
  }
  const signInPage = await loadHtml('sign-in.html');
  function signIn(startAddress: string, problem: string | null): PageFile {
    const shownProblem = problem === null ? '' : `<p class="problem" role="alert">${escapeHtml(problem)}</p>`;
    // Functions, because a '$' in a replacement text would mean something.
    const content = signInPage.content.replace(START_PLACE, () => escapeHtml(startAddress)).replace(PROBLEM_PLACE, () => shownProblem);
    return { contentType: signInPage.contentType, content };
  }
  return { files, account: await loadHtml('account.html'), join: await loadHtml('join.html'), signIn };
}
