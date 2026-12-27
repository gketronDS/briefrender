import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { findTransactionCommand } from './transaction-commands.ts';

test('a command that begins or ends a transaction is found, however it is written', () => {
  const files: [string, string][] = [
    ['CREATE TABLE a (id integer);\nCOMMIT;\nSELECT 1;', 'COMMIT'],
    ['begin;', 'BEGIN'],
    ['CREATE TABLE a (id integer); /* one */ Rollback -- two\n;', 'ROLLBACK'],
    ['-- a comment\ncommit/**/work', 'COMMIT'],
    ['START TRANSACTION;', 'START'],
    ['SELECT 1;END', 'END'],
    ["SELECT E'it\\'s'; COMMIT; SELECT 'x'", 'COMMIT'],
    ["PREPARE TRANSACTION 'x'", 'PREPARE TRANSACTION'],
  ];
  for (const [sql, command] of files) {
    assert.equal(findTransactionCommand(sql), command, sql);
  }
});

test('the same words elsewhere are not commands', () => {
  const files = [
    '', 'CREATE TABLE commits (begin_at integer)', "SELECT 'x; COMMIT; y'", 'SELECT "a; COMMIT; b"', '-- x; COMMIT;\nSELECT 1',
    '/* x; COMMIT; */ SELECT 1', 'CREATE FUNCTION f() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RETURN NEW; END $$;',
    'DO $body$ BEGIN PERFORM 1; END; $body$', 'PREPARE plan AS SELECT 1',
  ];
  for (const sql of files) {
    assert.equal(findTransactionCommand(sql), null, sql);
  }
});

test('the first real migration holds none', async () => {
  const path = new URL('../../migrations/0001_saved_projects.sql', import.meta.url);
  assert.equal(findTransactionCommand(await readFile(path, 'utf8')), null);
});
