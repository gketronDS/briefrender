import Anthropic from '@anthropic-ai/sdk';
import type { MessageBatchIndividualResponse } from '@anthropic-ai/sdk/resources/messages/batches';
import { DatabaseSync } from 'node:sqlite';
import type { DemonstrationDecisionRequest } from './decision.ts';
import { validateDemonstrationResult } from './demonstration-result.ts';
import type { buildBatchPreview } from './message-batch.ts';

type Preview = Awaited<ReturnType<typeof buildBatchPreview>>;
type Receipt = { request: string; trial: string; batch: string | null; outcome: string | null };

function openReceipts() {
  const db = new DatabaseSync('.scene-batches.sqlite');
  db.exec('CREATE TABLE IF NOT EXISTS receipts (hash TEXT PRIMARY KEY, request TEXT, trial TEXT, batch TEXT, outcome TEXT)');
  return db;
}

export async function submitApproved(request: DemonstrationDecisionRequest, preview: Preview) {
  const trial = preview.trials[0];
  const client = new Anthropic({ maxRetries: 0 });
  const db = openReceipts();
  try {
    // Reserve before the paid POST. A second click or a lost reply must never create another batch.
    const reserve = db.prepare('INSERT OR IGNORE INTO receipts(hash, request, trial) VALUES (?, ?, ?)');
    const claim = reserve.run(trial.paramsHash, JSON.stringify(request), trial.customId);
    if (!claim.changes) return;
    let batch;
    try {
      batch = await client.messages.batches.create(preview.batch);
    } catch (error) {
      const status = error instanceof Anthropic.APIError ? error.status : 'unknown';
      const summary = `Submission unconfirmed (HTTP ${status}). Check Anthropic batch history before another submission.`;
      db.prepare('UPDATE receipts SET outcome = ? WHERE hash = ?').run(JSON.stringify({ summary }), trial.paramsHash);
      return;
    }
    db.prepare('UPDATE receipts SET batch = ? WHERE hash = ?').run(batch.id, trial.paramsHash);
  } finally {
    db.close();
  }
}

function readDecision(request: DemonstrationDecisionRequest, reply: MessageBatchIndividualResponse['result']) {
  if (reply.type !== 'succeeded') return { summary: `Anthropic trial ${reply.type}.` };
  const message = reply.message;
  const identity = { model: message.model, messageId: message.id };
  if (message.stop_reason !== 'end_turn') return { ...identity, summary: `Claude stopped: ${message.stop_reason}.` };
  const blocks = message.content.filter(block => block.type === 'text');
  const text = blocks.map(block => block.text).join('');
  let envelope;
  try {
    envelope = JSON.parse(text);
  } catch {
    return { ...identity, summary: 'Rejected: response was not JSON.' };
  }
  const checked = validateDemonstrationResult(request, envelope?.result);
  if (!checked.ok) return { ...identity, summary: `Rejected: ${checked.reason}` };
  return { ...identity, summary: `Validated: ${checked.result.kind}`, result: checked.result };
}

export async function collectSubmission(hash: string) {
  const db = openReceipts();
  try {
    const row = db.prepare('SELECT * FROM receipts WHERE hash = ?').get(hash) as Receipt | undefined;
    if (!row) return { summary: 'No recorded submission for this preview.', done: true };
    const request: DemonstrationDecisionRequest = JSON.parse(row.request);
    const receipt = { request, trial: row.trial, batchId: row.batch };
    if (row.outcome) return { ...receipt, ...JSON.parse(row.outcome), done: true };
    if (!row.batch) return { ...receipt, summary: 'Awaiting receipt. If this persists, check Anthropic batch history.' };
    const batches = new Anthropic({ maxRetries: 0 }).messages.batches;
    const batch = await batches.retrieve(row.batch);
    if (batch.processing_status !== 'ended') return { ...receipt, summary: `Batch ${batch.processing_status}` };
    const replies = [];
    for await (const reply of await batches.results(row.batch)) replies.push(reply);
    let outcome;
    if (replies.length === 1 && replies[0].custom_id === row.trial) {
      outcome = readDecision(request, replies[0].result);
    } else {
      outcome = { summary: 'Rejected: returned trials differ from the submitted trial.' };
    }
    db.prepare('UPDATE receipts SET outcome = ? WHERE hash = ?').run(JSON.stringify(outcome), hash);
    return { ...receipt, ...outcome, done: true };
  } finally {
    db.close();
  }
}
