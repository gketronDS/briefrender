// Adds what a paid voice run cost to the trace of the plan run that wrote the plan. If no recorded
// run wrote it, the money is still spent, so the voice run becomes a trace of its own.
//
// As in outcome-recording.ts, nothing about tracking may stop the command or change its exit code,
// and whoever runs the command sends what was recorded.
import { isRecorded } from '../../orchestrator/gateway/langfuse-setup.ts';
import type { VoiceRequestFacts, VoiceRunFacts } from '../../orchestrator/gateway/voice-facts.ts';
import type { CliIo } from './cli.ts';
import { readDraft } from './draft-record.ts';
import type { DraftRecord } from './draft-record.ts';
import { decideOutcomeTracing, noteCodeVersion, recordAfterWork } from './outcome-recording.ts';
import type { OutcomeTracing, OutcomeTracking } from './outcome-recording.ts';
import { traceSessionId } from './trace-session.ts';
import type { PaidVoiceRun } from './voice-elevenlabs.ts';

export interface VoiceRecording {
  folder: string;
  tracing: OutcomeTracing;
  draft: DraftRecord | null;
}

// Called before anything is sent. The draft is read now, because it belongs to the plan that is
// about to be spoken; a plan run may write another one meanwhile.
export async function prepareVoiceRecording(folder: string, tracking: OutcomeTracking | undefined): Promise<VoiceRecording> {
  const tracing = await decideOutcomeTracing(tracking);
  noteCodeVersion(tracing.decision);
  const draft = isRecorded(tracing.decision) ? await readDraft(folder) : null;
  return { folder, tracing, draft };
}

// Called when the run and its files are done.
export async function recordPaidVoice(io: CliIo, { folder, tracing, draft }: VoiceRecording, paidRun: PaidVoiceRun): Promise<void> {
  const facts = voiceFacts(paidRun);
  if (facts.requests.length === 0) {
    return;
  }
  const planTrace = draft?.planTrace ?? null;
  await recordAfterWork(io, tracing, {
    command: 'voice run',
    adding: 'Adding the cost of this voice run, and no text,',
    target: planTrace === null ? 'a trace of its own' : 'the trace of its plan run',
    // Always 'paid', also when the free stand-in wrote the plan: this money was really spent.
    readRunFacts: async () => ({
      environment: 'paid',
      sessionId: planTrace?.sessionId ?? (await traceSessionId(folder)),
      experimentAttempt: planTrace?.experimentAttempt,
    }),
    prepare: async () => (run) => run.recordVoice(planTrace, facts),
  });
}

export function voiceFacts({ preview, outcome, records, startedAt, endedAt }: PaidVoiceRun): VoiceRunFacts {
  const requests = records.flatMap((record): VoiceRequestFacts[] => {
    const { characters, reportedCharacterCost, sentAt } = record;
    if (sentAt === null || record.outcome === 'not_sent') {
      return [];
    }
    // Still 'waiting' when the disk failed before the answer was dealt with.
    const requestOutcome = record.outcome === 'waiting' ? 'uncertain' : record.outcome;
    return [{ outcome: requestOutcome, characters, reportedCharacterCost, sentAt, endedAt: record.endedAt ?? endedAt }];
  });
  const { model, usdPer1000Characters, requests: approvedRequests } = preview;
  return { outcome, model, usdPer1000Characters, approvedRequests, startedAt, endedAt, requests };
}
