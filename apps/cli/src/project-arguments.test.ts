import assert from 'node:assert/strict';
import { test } from 'node:test';
import { parseProjectArguments } from './project-arguments.ts';

test('each command with all of its options', () => {
  const cases = [
    ['migrate', { command: 'migrate' }],
    ['create job', { command: 'create', folder: 'job', name: null, originalPath: null }],
    ['create job --name Talk --original a.pptx', { command: 'create', folder: 'job', name: 'Talk', originalPath: 'a.pptx' }],
    ['open id --out job', { command: 'open', projectId: 'id', folder: 'job', versionNumber: undefined, withOriginal: false }],
    ['open id --out job --version 12', { command: 'open', projectId: 'id', folder: 'job', versionNumber: 12, withOriginal: false }],
    ['open id --with-original --out job', { command: 'open', projectId: 'id', folder: 'job', versionNumber: undefined, withOriginal: true }],
    ['save job', { command: 'save', folder: 'job', originalPath: null }],
    ['save job --original a.pptx', { command: 'save', folder: 'job', originalPath: 'a.pptx' }],
    ['status job', { command: 'status', folder: 'job' }],
    ['list', { command: 'list', projectId: null }],
    ['list id', { command: 'list', projectId: 'id' }],
  ] as const;
  for (const [line, expected] of cases) {
    assert.deepEqual(parseProjectArguments(line.split(' ')), expected, line);
  }
});

test('anything else is bad usage', () => {
  const lines = [
    '', 'edit job', 'migrate job', 'create', 'create a b', 'create job --out x', 'open id', 'open --out job', 'open id --out job --version 0',
    'open id --out job --version 1.5', 'open id --out job --version -1', 'open id --out job --with-original=no', 'save job --with-original', 'save', 'save job --name x', 'status', 'status a b', 'list a b', 'toString',
  ];
  for (const line of lines) {
    assert.equal(parseProjectArguments(line.split(' ')), null, line);
  }
  // Often a shell variable that was never set.
  for (const argv of [['create', ' '], ['create', 'job', '--name', ''], ['create', 'job', '--original', ''], ['open', 'id', '--out', ' ']]) {
    assert.equal(parseProjectArguments(argv), null, argv.join('|'));
  }
});
