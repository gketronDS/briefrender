// The two readers that take a few lines out of a program or a settings file.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readComposeServices, readManifestDescription } from './manifest-lines.ts';
import { readOpeningComment } from './opening-comment.ts';

test('the opening comment is found below a legal notice, in each style', () => {
  const explains = 'Fires the pots one after another.';
  assert.deepEqual(readOpeningComment(`#!/usr/bin/env node\n// Copyright 2026 Example\n\n// ${explains}\n// Slowly.\ncode();\n`), { text: `// ${explains}\n// Slowly.`, firstLine: 4, lastLine: 5 });
  assert.equal(readOpeningComment(`/**\n * ${explains}\n */\ncode();`)?.lastLine, 3);
  assert.equal(readOpeningComment(`"""${explains}"""\nimport os`)?.lastLine, 1);
  assert.equal(readOpeningComment(`# ${explains}\nimport os`)?.lastLine, 1);
});

test('a comment further down or one that says little is not taken', () => {
  assert.equal(readOpeningComment('import x;\n// Fires the pots one after another.'), null);
  assert.equal(readOpeningComment('// main\ncode();'), null);
  assert.equal(readOpeningComment(''), null);
});

test("a manifest's own description is found, not one deeper in the file", () => {
  const json = '{\n  "config": {\n    "description": "deeper"\n  },\n  "description": "Fires pots"\n}';
  assert.deepEqual(readManifestDescription('package.json', json), { text: '  "description": "Fires pots"', firstLine: 5, lastLine: 5 });
  assert.equal(readManifestDescription('package.json', '{"description": 7}'), null);
  assert.equal(readManifestDescription('package.json', 'not json'), null);
  const toml = '[tool.other]\ndescription = "deeper"\n[project]\ndescription = "Fires pots"\n';
  assert.equal(readManifestDescription('pyproject.toml', toml)?.firstLine, 4);
});

test('a service gives its name and image, and never its passwords', () => {
  const compose = ['services:', '  # the store', '  db:', '    image: postgres:16', '    environment:', '      POSTGRES_PASSWORD: not-a-real-one', '  api:', '    environment:', '      KEY: not-a-real-one', 'volumes:', '  data:'].join('\n');
  const services = readComposeServices(compose);
  assert.deepEqual(services, [
    { text: '  db:\n    image: postgres:16', firstLine: 3, lastLine: 4 },
    { text: '  api:', firstLine: 7, lastLine: 7 },
  ]);
  assert.ok(!JSON.stringify(services).includes('not-a-real-one'));
});
