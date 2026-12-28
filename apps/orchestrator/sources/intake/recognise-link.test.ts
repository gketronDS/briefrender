import assert from 'node:assert/strict';
import { test } from 'node:test';
import { IntakeError } from './intake-error.ts';
import { recogniseLink } from './recognise-link.ts';

function refusal(link: string): IntakeError {
  try {
    recogniseLink(link);
  } catch (error) {
    assert.ok(error instanceof IntakeError);
    return error;
  }
  assert.fail(`${link} was accepted`);
}

test('a repository, however its link is written', () => {
  const repository = { kind: 'repository', label: 'The GitHub repository langfuse/langfuse', owner: 'langfuse', name: 'langfuse' };
  for (const link of ['https://github.com/langfuse/langfuse', 'github.com/langfuse/langfuse/', 'https://www.github.com/langfuse/langfuse.git', 'https://github.com/langfuse/langfuse?tab=readme#top']) {
    assert.deepEqual(recogniseLink(link), repository, link);
  }
  assert.deepEqual(recogniseLink('https://github.com/a/b/tree/v2'), { kind: 'repository', label: 'The GitHub repository a/b, at v2', owner: 'a', name: 'b', ref: 'v2' });
});

test('a folder and a file in a repository', () => {
  assert.deepEqual(recogniseLink('https://github.com/a/b/tree/main/my%20notes/x'), {
    kind: 'folder', label: 'The folder my notes/x in the GitHub repository a/b', owner: 'a', name: 'b', ref: 'main', path: 'my notes/x',
  });
  const links = [
    'https://github.com/a/b/blob/main/n%23/one%20two.ipynb', 'https://raw.githubusercontent.com/a/b/main/n%23/one%20two.ipynb',
    'https://raw.githubusercontent.com/a/b/refs/heads/main/n%23/one%20two.ipynb', 'https://nbviewer.org/github/a/b/blob/main/n%23/one%20two.ipynb',
    'https://colab.research.google.com/github/a/b/blob/main/n%23/one%20two.ipynb',
  ];
  for (const link of links) {
    const file = recogniseLink(link);
    assert.ok(file.kind === 'repository_file', link);
    assert.equal(file.label, 'A notebook in the GitHub repository a/b');
    assert.equal(file.filename, 'one two.ipynb');
    assert.equal(file.download.href, 'https://raw.githubusercontent.com/a/b/main/n%23/one%20two.ipynb');
    assert.equal(file.page, 'https://github.com/a/b/blob/main/n%23/one%20two.ipynb');
  }
});

test('a branch whose name holds a slash', () => {
  const file = recogniseLink('https://github.com/a/b/blob/feature%2Fx/c.md');
  assert.ok(file.kind === 'repository_file');
  assert.equal(file.download.href, 'https://raw.githubusercontent.com/a/b/feature/x/c.md');
  const folder = recogniseLink('https://github.com/a/b/tree/feature%2Fx/notes');
  assert.ok(folder.kind === 'folder');
  assert.deepEqual([folder.ref, folder.path], ['feature/x', 'notes']);
});

test('any other public page is a web page', () => {
  const page = recogniseLink('https://langfuse.com/docs');
  assert.equal(page.kind, 'page');
  assert.equal(page.label, 'A web page on langfuse.com');
  assert.equal(recogniseLink('https://github.com/features/actions').kind, 'page');
  for (const link of ['https://a.com/AC%2FDC', 'https://a.com/100%-guide', 'https://linear.app/blog/x', 'https://linear.app/changelog', 'https://www.figma.com/blog/x', 'https://www.notion.so/blog/x', 'https://dropbox.com/business']) {
    assert.equal(recogniseLink(link).kind, 'page', link);
  }
  // Not a site of Notion's.
  assert.equal(recogniseLink('https://mynotion.so/').kind, 'page');
});

test('says plainly what cannot be read', () => {
  const cases: [string, string, RegExp][] = [
    ['https://docs.google.com/document/d/1/edit', 'needs_account', /Google Docs asks people to sign in/],
    ['https://acme.sharepoint.com/x', 'needs_account', /SharePoint/],
    ['https://colab.research.google.com/drive/1', 'needs_account', /Google Colab/],
    ['https://linear.app/acme/issue/A-1/x', 'needs_account', /Linear/],
    ['https://www.figma.com/design/1/x', 'needs_account', /Figma/],
    ['https://www.notion.so/acme/Plan-0123456789abcdef0123456789abcdef', 'needs_account', /Notion/],
    ['https://github.com/a/b/blob/main/%zz', 'not_a_link', /signs/],
    ['https://www.youtube.com/watch?v=1', 'link_not_supported', /video/],
    ['https://gitlab.com/a/b', 'link_not_supported', /GitLab/],
    ['https://github.com/langfuse', 'link_not_supported', /person or company/],
    ['https://github.com/a/b/pull/1', 'link_not_supported', /That page of GitHub/],
    ['https://github.com/a/b/blob/main/..%2f..%2fc', 'not_a_link', /signs/],
    ['https://github.com/a%20b/c', 'link_not_supported', /not the name/],
    ['http://localhost/a', 'address_not_public', /public web/],
  ];
  for (const [link, code, words] of cases) {
    const error = refusal(link);
    assert.equal(error.code, code, link);
    assert.match(error.message, words);
  }
});
