import assert from 'node:assert/strict';
import { test } from 'node:test';
import { parseCollectArguments } from './collect-arguments.ts';

const BASE = ['github', 'example-org/example-repo', '--out', 'job'];
const REPOSITORY = { owner: 'example-org', name: 'example-repo' };

function refusalOf(argv: string[]): { code: string; message: string } {
  const parsed = parseCollectArguments(argv);
  assert.ok('refusal' in parsed, 'the arguments were accepted');
  return parsed.refusal;
}

test('reads the repository and the folder; with no dates it takes the newest 30', () => {
  assert.deepEqual(parseCollectArguments(BASE), {
    args: { repository: REPOSITORY, folder: 'job', selection: { kind: 'newest', count: 30 }, sizes: false },
  });
});

test('a window runs from the start of the first day to the end of the last, in UTC', () => {
  const parsed = parseCollectArguments([...BASE, '--since', '2026-03-01', '--until', '2026-03-31', '--sizes']);
  assert.ok('args' in parsed);
  assert.deepEqual(parsed.args.selection, { kind: 'window', since: '2026-03-01T00:00:00.000Z', until: '2026-03-31T23:59:59.999Z' });
  const openEnd = parseCollectArguments([...BASE, '--until', '2026-03-31']);
  assert.ok('args' in openEnd);
  assert.deepEqual(openEnd.args.selection, { kind: 'window', since: null, until: '2026-03-31T23:59:59.999Z' });
  assert.equal(parsed.args.sizes, true);
});

test('reads named pull requests, each once', () => {
  const parsed = parseCollectArguments([...BASE, '--pulls', '12,3,12']);
  assert.ok('args' in parsed);
  assert.deepEqual(parsed.args.selection, { kind: 'numbers', numbers: [12, 3] });
});

const refusals: [string, string[], string, RegExp][] = [
  ['no arguments', [], 'usage', /^Usage: npm run cli -- collect github /],
  ['no folder', ['github', 'example-org/example-repo'], 'usage', /^Usage/],
  ['a blank folder', ['github', 'example-org/example-repo', '--out', ' '], 'usage', /^Usage/],
  ['an unknown option', [...BASE, '--token', 'x'], 'usage', /^Usage/],
  ['another source', ['gitlab', 'a/b', '--out', 'job'], 'unknown_source', /^The only source that can be collected from is github, not "gitlab"\.$/],
  ['a hostile source word', ['\u202egit\u001b[2J'], 'unknown_source', /not "\\u202egit\\u001b\[2J"\.$/],
  ['an address for a repository', ['github', 'https://github.com/a/b', '--out', 'job'], 'invalid_repository', /<owner>\/<repo>/],
  ['a repository name that climbs', ['github', 'example-org/..', '--out', 'job'], 'invalid_repository', /<owner>\/<repo>/],
  ['a query in the name', ['github', 'example-org/a?b', '--out', 'job'], 'invalid_repository', /<owner>\/<repo>/],
  ['a word for a date', [...BASE, '--since', 'yesterday'], 'invalid_date', /^--since "yesterday" is not a date/],
  ['a day that does not exist', [...BASE, '--until', '2026-02-30'], 'invalid_date', /^--until/],
  ['a window that ends before it starts', [...BASE, '--since', '2026-03-02', '--until', '2026-03-01'], 'window_reversed', /after/],
  ['numbers that are not whole', [...BASE, '--pulls', '3,x'], 'invalid_pulls', /whole numbers/],
  ['pull request zero', [...BASE, '--pulls', '0'], 'invalid_pulls', /whole numbers/],
  ['too many numbers', [...BASE, '--pulls', Array.from({ length: 301 }, (_, i) => i + 1).join(',')], 'too_many_pulls', /at most 300/],
  ['numbers with a window', [...BASE, '--pulls', '3', '--since', '2026-03-01'], 'conflicting_options', /--pulls/],
];
for (const [name, argv, code, sentence] of refusals) {
  test(`refuses ${name} as ${code}`, () => {
    const refusal = refusalOf(argv);
    assert.equal(refusal.code, code);
    assert.match(refusal.message, sentence);
    assert.ok(!refusal.message.includes('\n'));
  });
}
