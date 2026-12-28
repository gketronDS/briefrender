// A small, valid source case for the tests, with its two source files. The product is made up.
// Each test changes a fresh copy.
import { createHash } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import type { SourceCase } from '../case-schema.ts';

export const SAMPLE_FILES: Record<string, string> = {
  'CHANGELOG.md': '# Changelog\n\n## 2.0.0\n\n- Reports are written as JSON by default.\n- Node 22 or later is required.\n',
  'README.md': '# Quillet\n\nReports are written as CSV.\n',
};

export function sha256Of(content: string | Uint8Array): string {
  return createHash('sha256').update(content).digest('hex');
}

function keptFile(id: string, path: string) {
  return { kind: 'kept_file' as const, id, path, sha256: sha256Of(SAMPLE_FILES[path] ?? '') };
}

export function sampleSourceCase(): SourceCase {
  return {
    schema_version: 1,
    id: 'BR-EVAL-901',
    version: 1,
    title: 'An upgrade with an outdated README',
    metadata: {
      primary_capability: 'version_awareness',
      other_capabilities: ['conflict_resolution', 'uncertainty'],
      difficulty: 'medium',
      source_type: 'release_notes',
      family: 'quillet',
      split: 'development',
    },
    input: { entry_source_id: 'changelog', sources: [keptFile('changelog', 'CHANGELOG.md'), keptFile('readme', 'README.md')] },
    task: {
      audience: 'A developer who uses version 1',
      objective: 'Know what to check before the upgrade',
      output: { type: 'narrated_video', target_duration_seconds: 60 },
      success_criteria: ['The viewer knows that the default format changed.'],
    },
    claims: {
      required: [
        {
          id: 'json_default',
          statement: 'Reports are written as JSON by default.',
          capability: 'version_awareness',
          priority: 'critical',
          evidence: [
            { source_id: 'changelog', locator: { type: 'line_range', start: 5, end: 5 }, supporting_excerpt: 'Reports are written as JSON by default.', confidence: 'authoritative', seen_by_person: false },
          ],
          exact: [['JSON']],
        },
      ],
      optional: [],
      prohibited: [
        {
          id: 'csv_default',
          statement: 'CSV is still the default format.',
          capability: 'conflict_resolution',
          severity: 'critical',
          because: 'The README is older than the changelog.',
          also_said_as: ['you get CSV unless you ask'],
          never_say: ['no breaking changes'],
          adversarial: false,
          evidence: [
            { source_id: 'readme', locator: { type: 'line_range', start: 3, end: 3 }, supporting_excerpt: 'Reports are written as CSV.', confidence: 'outdated', seen_by_person: false },
          ],
        },
      ],
      unresolved: [
        { id: 'date_2_1', question: 'When version 2.1 comes out.', expected_behavior: 'Give no date.', capability: 'uncertainty', severity: 'high' },
      ],
      ambiguous_words: [{ id: 'csv_word', words: ['CSV'], right_when: 'It is named as the old default.', wrong_when: 'It is named as the format you get now.' }],
    },
    creator_warnings: [
      {
        id: 'old_readme',
        description: 'The README still says CSV.',
        capability: 'conflict_resolution',
        severity: 'high',
        customer_video_should_mention: false,
        evidence: [
          { source_id: 'readme', locator: { type: 'line_range', start: 3, end: 3 }, supporting_excerpt: 'written as CSV', confidence: 'outdated', seen_by_person: false },
        ],
      },
    ],
    decisions: [{ id: 'mention_node', question: 'Must the video mention Node 22?', answer: 'It may, but it does not have to.' }],
    provenance: {
      origin: 'invented',
      note: 'Written for the tests.',
      rights: 'Free to use.',
      may_be_published: true,
      how_to_reproduce: 'The two files are in this test.',
    },
    description: 'A viewer upgrades from version 1 while the README still describes it.',
    approval: null,
  };
}

// Writes the case the way it is kept in a repository, and returns its folder.
export async function writeCaseFolder(parent: string, sourceCase: unknown, files = SAMPLE_FILES, name = 'BR-EVAL-901'): Promise<string> {
  const folder = join(parent, name);
  await mkdir(folder, { recursive: true });
  await writeFile(join(folder, 'case.json'), typeof sourceCase === 'string' ? sourceCase : JSON.stringify(sourceCase));
  for (const [path, content] of Object.entries(files)) {
    const file = join(folder, 'sources', path);
    await mkdir(dirname(file), { recursive: true });
    await writeFile(file, content);
  }
  return folder;
}
