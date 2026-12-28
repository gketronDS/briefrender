import assert from 'node:assert/strict';
import { mkdtemp, readdir, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { folderSender } from './folder-sender.ts';

test('writes the mail as files, and a repeat writes the same files', async () => {
  const folder = await mkdtemp(join(tmpdir(), 'mail-'));
  try {
    const sender = folderSender(join(folder, 'sent'));
    const mail = { id: 'id-1', kind: 'video-ready', from: 'a@example.com', to: 'ada@example.com', subject: 'Ready', text: 'It is ready.', html: '<p>It is ready.</p>' };
    const signal = new AbortController().signal;
    assert.deepEqual(await sender.send(mail, signal), { kind: 'accepted', providerMessageId: 'folder:id-1' });
    await sender.send(mail, signal);
    assert.deepEqual((await readdir(join(folder, 'sent'))).sort(), ['video-ready-id-1.html', 'video-ready-id-1.txt']);
    assert.equal(await readFile(join(folder, 'sent', 'video-ready-id-1.txt'), 'utf8'), 'From: a@example.com\nTo: ada@example.com\nSubject: Ready\n\nIt is ready.\n');
  } finally {
    await rm(folder, { recursive: true });
  }
});
