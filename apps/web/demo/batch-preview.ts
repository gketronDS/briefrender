import { fileURLToPath } from 'node:url';
import { collectBatchCases } from './batch-cases.ts';
import { buildBatchPreview } from './message-batch.ts';

export async function prepareBatchPreview() {
  const cases = await collectBatchCases();
  return buildBatchPreview(cases, 5);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const preview = await prepareBatchPreview();
  console.log(JSON.stringify(preview, null, 2));
}
