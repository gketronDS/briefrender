// Sends the approved scenes, one at a time, and saves each clip before the next is asked for.
// The first problem stops the run: nothing is ever sent twice, and what was saved stays.
import { sceneEntry } from '../produce-voice.ts';
import { savedClipDriver, saveClip } from './saved-clips.ts';
import { clipSavedElsewhere, clipSavedWithoutRecord, speechFailed } from '../voice-issues.ts';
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
  // See SpeechResult; null also while there is no answer.
  reportedCharacterCost: number | null;
  // Null when the request never left.
  sentAt: Date | null;
  // Null while there is no answer.
  endedAt: Date | null;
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
  // Told of the problem that stops the run, before anything else is written: it may say where
  // paid audio is, and a full disk can make the next write fail.
  report: (issue: VoiceIssue) => void;
}

export type PaidRunResult = { status: 'finished' } | { status: 'interrupted' } | { status: 'failed' };

async function sendScene(run: PaidRun, { scene, text }: SceneToSend, record: SpeechCallRecord): Promise<VoiceIssue | null> {
  const request: SpeechRequest = { voice: run.voice, model: run.model, text };
  record.sentAt = new Date();
  const reply = await run.send(request, run.abandon);
  record.endedAt = new Date();
  record.reportedCharacterCost = reply.reportedCharacterCost;
  if (reply.status === 'failed') {
    record.outcome = reply.mayBeBilled ? 'uncertain' : 'refused';
    record.reason = reply.reason;
    return speechFailed(scene.id, reply.reason, reply.mayBeBilled);
  }
  const saved = await saveClip(run.survey.work.realJobFolder, scene.id, request, reply.audio, reply.timing);
  if (saved.status === 'lost') {
    record.outcome = 'uncertain';
    record.reason = `the audio arrived but could be written neither in voice/elevenlabs/ (${saved.usualPlaceProblem}) nor in the job folder (${saved.secondPlaceProblem})`;
    return speechFailed(scene.id, record.reason, true);
  }
  record.outcome = 'saved';
  // The clip is safe, but the disk is in trouble: the next one might not be, so the run stops.
  if (saved.usualPlaceProblem !== null) {
    return clipSavedElsewhere(scene.id, saved.file, saved.usualPlaceProblem);
  }
  return saved.recordProblem === null ? null : clipSavedWithoutRecord(scene.id, saved.file, saved.recordProblem);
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
      run.report(speechFailed(item.scene.id, overApproval, false));
      return { status: 'failed' };
    }
    const record: SpeechCallRecord = {
      sceneId: item.scene.id,
      characters: item.characters,
      outcome: 'waiting',
      reason: null,
      reportedCharacterCost: null,
      sentAt: null,
      endedAt: null,
    };
    records.push(record);
    await run.saveRecords(records);
    // An interruption may have come while the record was written.
    if (guard.isStopped()) {
      record.outcome = 'not_sent';
      await run.saveRecords(records);
      return { status: 'interrupted' };
    }

    const issue = await sendScene(run, item, record);
    if (issue !== null) {
      run.report(issue);
    }
    await run.saveRecords(records);
    if (issue !== null) {
      return { status: 'failed' };
    }
    const measured = await sceneEntry(item.scene, undefined, saved, survey.work);
    if ('issue' in measured) {
      run.report(measured.issue);
      return { status: 'failed' };
    }
    survey.entries.set(item.scene.id, measured.entry);
  }
  return guard.isStopped() ? { status: 'interrupted' } : { status: 'finished' };
}
