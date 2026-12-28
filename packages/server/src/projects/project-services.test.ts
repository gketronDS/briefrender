import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Database } from '../db/database.ts';
import { LOCAL_PRINCIPAL } from '../ports.ts';
import { createSampleProject, writeLocalFile } from '../testing/sample-project.ts';
import { storedObject, uploadFiles } from './project-services.ts';

test('a failed upload is reported before any transaction opens', async () => {
  const noTransaction = () => { throw new Error('a transaction was opened'); };
  const database: Database = { write: noTransaction, readSnapshot: noTransaction, close: async () => {} };
  const sample = await createSampleProject(database);
  try {
    const good = await writeLocalFile(sample.folder, 'assets/good.png', 'good');
    const missing = { ...good, sourcePath: `${good.sourcePath}.gone`, sha256: 'a'.repeat(64) };
    const upload = uploadFiles(sample.services, LOCAL_PRINCIPAL, [good, missing]);
    await assert.rejects(upload, { name: 'ObjectStoreError', code: 'storage_failed' });
    assert.equal(await sample.services.objects.has(storedObject(LOCAL_PRINCIPAL, good)), true);
  } finally {
    await sample.remove();
  }
});
