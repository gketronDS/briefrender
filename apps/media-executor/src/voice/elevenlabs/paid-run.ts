// Sends the approved scenes, one at a time, and saves each clip before the next is asked for.
// The first problem stops the run: nothing is ever sent twice, and what was saved stays.
import { sceneEntry } from '../produce-voice.ts';
import { savedClipDriver, saveClip } from './saved-clips.ts';
import { speechFailed } from '../voice-issues.ts';
import type { VoiceIssue } from '../voice-issues.ts';
import type { SendSpeech, SpeechRequest } from './client.ts';
import type { SpeechGuard } from './spending-guard.ts';
import type { SceneToSend, VoiceSurvey } from './survey.ts';

// What became of one request:
//   waiting    sent (or about to be), with no answer yet; left standing if the program is killed
//   not_sent   an interruption came first
//   saved      answered, and its clip is saved
//   refused    the service said no before making any sound
//   uncertain  it may have been billed, but no clip was saved
export type RequestOutcome = 'waiting' | 'not_sent' | 'saved' | 'refused' | 'uncertain';

export interface SpeechCallRecord {
  sceneId: string;
  characters: number;
  outcome: RequestOutcome;
  reason: string | null;
}

export interface PaidRun {
  survey: VoiceSurvey;
  voice: string;
  model: string;
  send: SendSpeech;
  guard: SpeechGuard;
  // Aborted when the run may no longer wait for a reply.
  abandon: AbortSignal;
  // Called with every change, before a request is sent and after its answer, so that the cost
  // record on disk is right even if the program is killed.
  saveRecords: (records: readonly SpeechCallRecord[]) => Promise<void>;
}

export type PaidRunResult = { status: 'finished' } | { status: 'interrupted' } | { status: 'failed'; issue: VoiceIssue };

async function saveOrExplain(run: PaidRun, sceneId: string, request: SpeechRequest, reply: { audio: Buffer; timing: Parameters<typeof saveClip>[4] }): Promise<string | null> {
  try {
    await saveClip(run.survey.work.realJobFolder, sceneId, request, reply.audio, reply.timing);
    return null;
  } catch (error) {
    const code = error instanceof Error && 'code' in error ? String(error.code) : 'an unexpected error';
    return `the audio arrived but could not be saved (${code})`;
  }
}

async function sendScene(run: PaidRun, { scene, text }: SceneToSend, record: SpeechCallRecord): Promise<VoiceIssue | null> {
  const request: SpeechRequest = { voice: run.voice, model: run.model, text };
  const reply = await run.send(request, run.abandon);
  if (reply.status === 'failed') {
    record.outcome = reply.mayBeBilled ? 'uncertain' : 'refused';
    record.reason = reply.reason;
    return speechFailed(scene.id, reply.reason, reply.mayBeBilled);
  }
  const problem = await saveOrExplain(run, scene.id, request, reply);
  if (problem !== null) {
    record.outcome = 'uncertain';
    record.reason = problem;
    return speechFailed(scene.id, problem, true);
  }
  record.outcome = 'saved';
  return null;
}

// Adds an entry to `survey.entries` for every scene whose clip was saved and can be used.
export async function sendApprovedScenes(run: PaidRun): Promise<PaidRunResult> {
  const { survey, guard } = run;
  const saved = savedClipDriver(run.voice, run.model);
  const records: SpeechCallRecord[] = [];
  for (const item of survey.toSend) {
    if (guard.isStopped()) {
      return { status: 'interrupted' };
    }
    const overApproval = guard.reserve(item.characters);
    if (overApproval !== null) {
      return { status: 'failed', issue: speechFailed(item.scene.id, overApproval, false) };
    }
    const record: SpeechCallRecord = { sceneId: item.scene.id, characters: item.characters, outcome: 'waiting', reason: null };
    records.push(record);
    await run.saveRecords(records);
    // An interruption may have come while the record was written.
    if (guard.isStopped()) {
      record.outcome = 'not_sent';
      await run.saveRecords(records);
      return { status: 'interrupted' };
    }

    const issue = await sendScene(run, item, record);
    await run.saveRecords(records);
    if (issue !== null) {
      return { status: 'failed', issue };
    }
    const measured = await sceneEntry(item.scene, undefined, saved, survey.work);
    if ('issue' in measured) {
      return { status: 'failed', issue: measured.issue };
    }
    survey.entries.set(item.scene.id, measured.entry);
  }
  return guard.isStopped() ? { status: 'interrupted' } : { status: 'finished' };
}
