import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import type { MessageBatchIndividualResponse } from '@anthropic-ai/sdk/resources/messages/batches';
import type { prepareBatchPreview } from './batch-preview.ts';
import type { DemonstrationDecisionRequest } from './decision.ts';
import { validateDemonstrationResult } from './demonstration-result.ts';

// Only these reviewed downloads are accepted. Their original bytes include the
// request basis and provider metadata, so the replay never reconstructs either.
const previewDigest = '1d0f8a0644b1e3c5953c535d418301d9763f4fa11c328e0ca59856ca4e551507';
const resultsDigest = '0c46c3766d9b33670c6bceb9452dd745c66ccabac95ca55a5cf138e0f9abddce';
type Preview = Awaited<ReturnType<typeof prepareBatchPreview>>;
type Results = { batchId: string; replies: MessageBatchIndividualResponse[] };

async function readReviewedFile(path: string, expectedDigest: string) {
  const bytes = await readFile(path);
  const digest = createHash('sha256').update(bytes).digest('hex');
  if (digest !== expectedDigest) throw new Error(`File differs from the reviewed batch artifact: ${path}`);
  return JSON.parse(bytes.toString('utf8'));
}

function readTrial(preview: Preview, results: Results, trialId: string) {
  const submission = preview.batch.requests.find(entry => entry.custom_id === trialId);
  const content = submission?.params.messages[0]?.content;
  const reply = results.replies.find(entry => entry.custom_id === trialId);
  if (typeof content !== 'string' || reply?.result.type !== 'succeeded') {
    throw new Error(`Missing stored request or successful reply for ${trialId}`);
  }
  const request: DemonstrationDecisionRequest = JSON.parse(content);
  const message = reply.result.message;
  const blocks = message.content.filter(block => block.type === 'text');
  const replyText = blocks.map(block => block.text).join('');
  const envelope = JSON.parse(replyText);
  return { trialId, request, candidate: envelope.result as unknown, model: message.model, messageId: message.id };
}

type Trial = ReturnType<typeof readTrial>;

function checkPair(stored: Trial, returned: Trial) {
  const checked = validateDemonstrationResult(stored.request, returned.candidate);
  return {
    request: stored.request, requestTrial: stored.trialId, replyTrial: returned.trialId,
    model: returned.model, messageId: returned.messageId, checked,
  };
}

export async function loadReplay(paths: string[]) {
  if (paths.length === 0) return null;
  if (paths.length !== 2) throw new Error('Replay requires both preview.json and results.json.');
  const preview: Preview = await readReviewedFile(paths[0], previewDigest);
  const results: Results = await readReviewedFile(paths[1], resultsDigest);
  const proposal = readTrial(preview, results, 'bothRoles-1-e1c34fc6f0314dec5631');
  const failedProbe = readTrial(preview, results, 'failed-2-8325410e292518b09bd2');
  return {
    batchId: results.batchId,
    proposal: checkPair(proposal, proposal),
    needsEvidence: checkPair(failedProbe, failedProbe),
    // A deliberate cross-pair of original records exercises the same validator.
    mismatch: checkPair(failedProbe, proposal),
  };
}

export type BatchReplay = Awaited<ReturnType<typeof loadReplay>>;
