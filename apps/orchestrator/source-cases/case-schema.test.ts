import assert from 'node:assert/strict';
import { test } from 'node:test';
import { SourceCaseSchema } from './case-schema.ts';
import type { SourceCase } from './case-schema.ts';
import { sampleSourceCase } from './testing/sample-case.ts';

function messagesAfter(change: (sourceCase: SourceCase) => void): string {
  const sourceCase = sampleSourceCase();
  change(sourceCase);
  const parsed = SourceCaseSchema.safeParse(sourceCase);
  return parsed.success ? '' : parsed.error.issues.map((issue) => `${issue.path.join('.')}: ${issue.message}`).join('\n');
}

test('the sample case is valid', () => {
  assert.equal(messagesAfter(() => {}), '');
});

const refusals: [name: string, change: (sourceCase: SourceCase) => void, expected: RegExp][] = [
  ['an unknown field', (item) => Object.assign(item, { evaluators: [] }), /evaluators/],
  ['a required claim without evidence', (item) => void (item.claims.required[0]!.evidence = []), /claims\.required\.0\.evidence/],
  ['no required claim', (item) => void (item.claims.required = []), /claims\.required/],
  ['no prohibited claim', (item) => void (item.claims.prohibited = []), /claims\.prohibited/],
  ['ambiguous words without words', (item) => void (item.claims.ambiguous_words[0]!.words = []), /claims\.ambiguous_words/],
  ['two sources with one name', (item) => void (item.input.sources[1]!.id = 'changelog'), /two sources are called "changelog"/],
  ['a path from the top of the disk', (item) => void (item.input.sources[0]!.path = '/etc/hosts'), /inside the sources folder/],
  ['a path with a backslash', (item) => void (item.input.sources[0]!.path = 'a\\b'), /inside the sources folder/],
  ['a repository address with a password', (item) => void (item.input.sources[0] = { ...item.input.sources[0]!, kind: 'git_file', repository: 'https://me:secret@example.com/r', commit: 'a'.repeat(40) }), /user name or a password/],
  ['a path that leaves the sources folder', (item) => void (item.input.sources[0]!.path = '../secret'), /\.\./],
  ['an entry point that is no source', (item) => void (item.input.entry_source_id = 'other'), /"other" is not one of the sources/],
  ['evidence in an unknown source', (item) => void (item.claims.required[0]!.evidence[0]!.source_id = 'other'), /"json_default" names the source "other"/],
  ['two judged things with one name', (item) => void (item.creator_warnings[0]!.id = 'json_default'), /two claims or warnings are called "json_default"/],
  ['a file listed twice', (item) => void (item.input.sources[1]!.path = 'CHANGELOG.md'), /"CHANGELOG.md" is listed twice/],
  ['a required claim that only outdated evidence supports', (item) => void (item.claims.required[0]!.evidence[0]!.confidence = 'outdated'), /outdated evidence alone/],
  ['a required wording that is forbidden', (item) => void (item.claims.required[0]!.exact = [['No breaking changes in JSON']]), /which "csv_default" forbids/],
  ['a capability the metadata leaves out', (item) => void (item.metadata.other_capabilities = ['uncertainty']), /"conflict_resolution", which the metadata does not list/],
  ['a line range that ends before it starts', (item) => void (item.claims.required[0]!.evidence[0]!.locator = { type: 'line_range', start: 5, end: 4 }), /ends before it starts/],
];

for (const [name, change, expected] of refusals) {
  test(`refuses ${name}`, () => {
    assert.match(messagesAfter(change), expected);
  });
}
