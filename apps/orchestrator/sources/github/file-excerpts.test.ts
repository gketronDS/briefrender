// The two readers that take a few lines out of a program or a settings file.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readComposeServices, readManifestDescription } from './manifest-lines.ts';
import { readOpeningComment } from './opening-comment.ts';

test('the opening comment is found below a legal notice, in each style', () => {
  const explains = 'Fires the pots one after another.';
  assert.deepEqual(readOpeningComment(`#!/usr/bin/env node\n// Copyright 2026 Example\n\n// ${explains}\n// Slowly.\ncode();\n`), { text: `${explains}\nSlowly.`, firstLine: 4, lastLine: 5 });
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

test('a setting that shares the line, a build with arguments and an address with a name are not copied', () => {
  const secret = 'not-a-real-one';
  assert.equal(readManifestDescription('package.json', `{\n"description": "Kiln", "config": {"password": "${secret}"}\n}`), null);
  for (const setting of [`build: { args: { TOKEN: ${secret} } }`, `build: https://bob:${secret}@example.com/x.git`, `image: bob:${secret}@example.com/x`, `image: https://${secret}/x`, `image: \${PW:-${secret}}`]) {
    assert.equal(readComposeServices(`services:\n  api:\n    ${setting}`)[0]?.text, '  api:', setting);
  }
  assert.equal(readComposeServices(`services:\n  db: # ${secret}`)[0]?.text, '  db:');
  assert.equal(readManifestDescription('package.json', `{\n"description":"${secret}","description":"Kiln"\n}`), null);
  assert.equal(readOpeningComment(`/* Fires the pots one after another. */ const KEY = "${secret}";`), null);
  assert.equal(readOpeningComment(`"""Fires the pots one after another."""; KEY = "${secret}"`), null);
  assert.equal(readComposeServices('services:\n  web:\n    image: localhost:5000/web:1.2')[0]?.lastLine, 3);
  assert.equal(readComposeServices('services:\n  web:\n    image: example/web:${TAG:-4}')[0]?.lastLine, 3);
});

test('code after the closing mark of a longer comment is not copied, and a star and slash in a # line close nothing', () => {
  assert.equal(readOpeningComment('"""\nFires the pots one after another.\n"""; KEY = "x"'), null);
  assert.equal(readOpeningComment('"""\nFires the pots one after another.\n"""\nimport os')?.lastLine, 3);
  assert.equal(readOpeningComment('# Fires the pots one after another\n# and runs every */5 minutes.')?.lastLine, 2);
});

test('an old line end closes a // comment', () => {
  assert.equal(readOpeningComment("// Fires the pots one after another\rconst KEY = 'x';")?.text, 'Fires the pots one after another');
});

test('the marks of a comment are left out, and each line keeps its place', () => {
  const words = 'Fires the pots of `kiln` one after another.';
  const plain = 'Fires the pots of kiln one after another.';
  const comments = [
    [`//! ${words}\n//!\n//! - slowly`, `${plain}\n\n- slowly`],
    [`# ${words}\n#\n# - slowly`, `${plain}\n\n- slowly`],
    [`/**\n * ${words}\n *\n * - slowly\n */`, `\n${plain}\n\n- slowly\n`],
    [`/* ${words} */`, plain],
    [`"""${words}\n\n- slowly\n"""`, `${plain}\n\n- slowly\n`],
  ];
  for (const [comment, expected] of comments) {
    assert.equal(readOpeningComment(comment ?? '')?.text, expected);
  }
});

test('settings and programs made to be slow are read in a moment', () => {
  const started = performance.now();
  const line = `description="${'#"'.repeat(490)}\u2028x\n`;
  readManifestDescription('pyproject.toml', `[project]\n${line.repeat(300)}`);
  readManifestDescription('pyproject.toml', `[project]\ndescription = "${'\\\\'.repeat(150_000)}`);
  readOpeningComment('/* a */\n'.repeat(37_000));
  assert.ok(performance.now() - started < 2_000);
});

test('an unfinished description is not one, and a comment that is never closed ends with the text', () => {
  assert.equal(readManifestDescription('pyproject.toml', '[project]\ndescription = """\nFires pots'), null);
  assert.equal(readOpeningComment('/* Fires the pots one after another.\nSlowly.\n')?.lastLine, 2);
});
