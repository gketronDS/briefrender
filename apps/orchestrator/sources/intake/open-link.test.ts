import assert from 'node:assert/strict';
import { test } from 'node:test';
import { GitHubError } from '../github/github-errors.ts';
import { IntakeError } from './intake-error.ts';
import { openLink } from './open-link.ts';
import type { OpenLinkOptions } from './open-link.ts';
import { recogniseLink } from './recognise-link.ts';

function options(github: (url: string) => Response, asked: string[] = []): OpenLinkOptions {
  return {
    safeFetch: async (url) => {
      asked.push(url.href);
      return { url: url.href, bytes: new Uint8Array([1]), contentType: 'text/plain' };
    },
    fetch: async (url, init) => {
      asked.push(String(url));
      assert.equal(new Headers(init?.headers).get('authorization'), null);
      return github(String(url));
    },
  };
}

const noGitHub = (): Response => assert.fail('GitHub was asked');

test('a repository is handed on without asking anyone', async () => {
  const asked: string[] = [];
  assert.deepEqual(await openLink(recogniseLink('https://github.com/a/b'), options(noGitHub, asked)), { kind: 'repository', owner: 'a', name: 'b' });
  assert.deepEqual(asked, []);
});

test('a file in a repository is fetched raw and keeps the address for people', async () => {
  const asked: string[] = [];
  const file = await openLink(recogniseLink('https://github.com/a/b/blob/main/x.md'), options(noGitHub, asked));
  assert.ok(file.kind === 'file');
  assert.equal(file.url, 'https://github.com/a/b/blob/main/x.md');
  assert.equal(file.filename, 'x.md');
  assert.deepEqual(asked, ['https://raw.githubusercontent.com/a/b/main/x.md']);
});

test('a folder of notebooks gives a choice whose links can be opened again', async () => {
  const asked: string[] = [];
  const entries = [{ name: 'a b.ipynb', type: 'file' }, { name: 'img', type: 'dir' }, { name: 'x.py', type: 'file' }, { name: 'c.ipynb', type: 'dir' }];
  const choice = await openLink(recogniseLink('https://github.com/o/r/tree/main/my%20notes'), options(() => Response.json(entries), asked));
  assert.deepEqual(asked, ['https://api.github.com/repos/o/r/contents/my%20notes?ref=main']);
  assert.deepEqual(choice, { kind: 'choose', notebooks: [{ name: 'a b.ipynb', link: 'https://github.com/o/r/blob/main/my%20notes/a%20b.ipynb' }], mayBeMore: false });
  assert.equal(recogniseLink('https://github.com/o/r/blob/main/my%20notes/a%20b.ipynb').kind, 'repository_file');
});

test('a folder without notebooks goes to the repository reader', async () => {
  const link = recogniseLink('https://github.com/o/r/tree/main/docs');
  assert.deepEqual(await openLink(link, options(() => Response.json([{ name: 'a.md', type: 'file' }]))), { kind: 'repository', owner: 'o', name: 'r', ref: 'main', path: 'docs' });
});

test('a folder that is not there, not a folder, or no longer wanted', async () => {
  const link = recogniseLink('https://github.com/o/r/tree/main/docs');
  await assert.rejects(openLink(link, options(() => new Response('{}', { status: 404 }))), (error) => error instanceof GitHubError && /no such public folder/.test(error.message));
  await assert.rejects(openLink(link, options(() => Response.json({ type: 'file' }))), (error) => error instanceof IntakeError && error.code === 'unreadable_reply');
  const stopped = { ...options(noGitHub), signal: AbortSignal.abort() };
  await assert.rejects(openLink(link, stopped), (error) => error instanceof IntakeError && error.code === 'stopped');
});

test('a page is named after the end of its address', async () => {
  const named = async (link: string) => {
    const file = await openLink(recogniseLink(link), options(noGitHub));
    return file.kind === 'file' ? file.filename : null;
  };
  assert.equal(await named('https://example.com/files/My%20report.pdf?x=1'), 'My report.pdf');
  assert.equal(await named('https://example.com/'), 'example.com');
});

// A site that sends every link on to `target`, unless it asks for that itself.
function redirecting(target: string, asked: string[] = []): OpenLinkOptions {
  return {
    ...options(noGitHub),
    safeFetch: async (url) => {
      asked.push(url.href);
      return { url: asked.length === 1 ? target : url.href, bytes: new Uint8Array([1]), contentType: '' };
    },
  };
}

test('looks again at where the redirects ended', async () => {
  const short = recogniseLink('https://bit.ly/x');
  for (const target of ['https://a.com/login?next=x', 'https://a.com/users/sign_in', 'https://accounts.google.com/v3/signin/identifier', 'https://docs.google.com/document/d/1']) {
    await assert.rejects(openLink(short, redirecting(target)), (error) => error instanceof IntakeError && error.code === 'needs_account', target);
  }
  const asked: string[] = [];
  const file = await openLink(short, redirecting('https://github.com/a/b/blob/main/x.md', asked));
  assert.ok(file.kind === 'file');
  assert.equal(file.filename, 'x.md');
  assert.deepEqual(asked, ['https://bit.ly/x', 'https://raw.githubusercontent.com/a/b/main/x.md']);
  assert.equal((await openLink(short, redirecting('https://github.com/a/b'))).kind, 'repository');
});

test('a name with half a character does not stop the list', async () => {
  const reply = (): Response => new Response('[{"name":"\\ud800.ipynb","type":"file"}]');
  const choice = await openLink(recogniseLink('https://github.com/o/r/tree/main/x'), options(reply));
  assert.ok(choice.kind === 'choose');
  assert.equal(choice.notebooks.length, 1);
});
