import assert from 'node:assert/strict';
import { test } from 'node:test';
import { IntakeError } from './intake-error.ts';
import { parsePublicUrl } from './public-url.ts';

function refusalCode(text: string): string {
  try {
    return `accepted ${parsePublicUrl(text).href}`;
  } catch (error) {
    assert.ok(error instanceof IntakeError);
    return error.code;
  }
}

test('reads a link, with or without https://, and drops what follows #', () => {
  assert.equal(parsePublicUrl('  https://github.com/langfuse/langfuse#readme ').href, 'https://github.com/langfuse/langfuse');
  assert.equal(parsePublicUrl('github.com/langfuse/langfuse').href, 'https://github.com/langfuse/langfuse');
  assert.equal(parsePublicUrl('http://example.com:80/a').href, 'http://example.com/a');
});

test('refuses what is not a web link', () => {
  for (const text of ['', 'hello', 'two words.com', 'file:///etc/passwd', 'ftp://example.com/a', 'data:text/html,x', 'javascript:alert(1)', 'localhost:3000']) {
    assert.equal(refusalCode(text), 'not_a_link', text);
  }
});

test('refuses this computer and private networks, however they are written', () => {
  const links = [
    'http://localhost/', 'http://localhost./', 'http://app.localhost/', 'http://127.0.0.1/', 'http://127.1/', 'http://2130706433/', 'http://0x7f.1/',
    'http://0177.0.0.1/', 'http://[::1]/', 'http://[::ffff:127.0.0.1]/', 'http://169.254.169.254/latest/meta-data/', 'http://metadata.google.internal/',
    'http://printer.local/', 'http://router/', 'https://example.com:8080/', 'http://１２７.0.0.1/',
  ];
  for (const link of links) {
    assert.equal(refusalCode(link), 'address_not_public', link);
  }
});

test('refuses a link with a user name', () => {
  assert.equal(refusalCode('https://me:secret@example.com/'), 'needs_account');
});
