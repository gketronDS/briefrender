// Brings a recording to the server and puts it in use. Each step ends in an event of take-flow.ts;
// nothing here is ever thrown away.
import type { Refusal, ScriptView } from '../../script-types.ts';
import { readTokenAgain, sendTake, useTake } from '../server-calls.ts';
import type { FlowEvent, Problem, SavedTake, TakeEnd } from './take-flow.ts';
import { saveProblem } from './take-sentences.ts';
import type { TeleprompterScene } from './teleprompter-types.ts';
import type { Recording } from './voice-recorder.ts';

// What the plan on the page says of a scene.
export interface RecordableScene {
  isSaved: boolean;
  canRecord: boolean;
  // Of its saved words.
  wordsSha256: string;
}

// What the recorder needs of the rest of the page.
export interface TakeRecorderHost {
  // Of the plan on the page.
  fingerprint(): string;
  // Null when the plan has no such scene.
  sceneToRecord(sceneId: string): RecordableScene | null;
  showView(view: ScriptView): void;
  // Shows the plan as it is on disk now and keeps the text that was typed. Null when that worked.
  loadPlan(): Promise<Refusal | null>;
  // Says it on the page itself, for when the teleprompter is closed.
  say(sentence: string): void;
}

// The take that is being made or that was made last.
export interface RecordedTake {
  scene: TeleprompterScene;
  // Of the words on the screen when the recording began.
  wordsSha256: string;
  end: TakeEnd;
  // Null until the recorder has stopped.
  recording: Recording | null;
}

export interface TakeSaver {
  save(take: RecordedTake, recording: Recording): Promise<void>;
  // After a failure, which `problem` describes.
  saveAgain(take: RecordedTake, problem: Problem): Promise<void>;
  useAgain(saved: SavedTake, problem: Problem | null): Promise<void>;
}

export function makeTakeSaver(host: TakeRecorderHost, happen: (event: FlowEvent) => void): TakeSaver {
  async function save({ scene, wordsSha256, end }: RecordedTake, recording: Recording): Promise<void> {
    const reply = await sendTake({ ...recording, sceneId: scene.id, wordsSha256, fingerprint: host.fingerprint() });
    if (!reply.ok) {
      happen({ kind: 'save_failed', problem: saveProblem(reply) });
      return;
    }
    const sceneNow = reply.view.scenes.find(({ id }) => id === scene.id);
    const takeNow = sceneNow?.takes.find(({ number }) => number === reply.take);
    const saved: SavedTake = {
      number: reply.take,
      sceneId: scene.id,
      sceneName: scene.name,
      url: takeNow?.url ?? null,
      end,
      isForTheseWords: takeNow?.forTheseWords ?? false,
      notes: reply.notes,
    };
    happen({ kind: 'saved', saved });
    host.showView(reply.view);
    // The newest take is nearly always the wanted one, but not one that the person did not finish.
    if (end === 'done' && saved.isForTheseWords) {
      happen({ kind: 'use_began' });
      await putInUse(saved);
    }
  }

  async function putInUse({ sceneId, number }: SavedTake): Promise<void> {
    const reply = await useTake({ base_fingerprint: host.fingerprint(), scene_id: sceneId, take: number, accept_other_words: false });
    if (!reply.ok) {
      happen({ kind: 'use_failed', problem: saveProblem(reply) });
      return;
    }
    host.showView(reply.view);
    happen({ kind: 'used' });
  }

  // The editor may have been started again meanwhile, and the plan may be another one.
  async function prepareAgain(problem: Problem | null): Promise<Refusal | null> {
    await readTokenAgain();
    return problem?.isConflict === true ? host.loadPlan() : null;
  }

  return {
    save,
    saveAgain: async (take, problem) => {
      const refusal = await prepareAgain(problem);
      if (refusal !== null || take.recording === null) {
        happen({ kind: 'save_failed', problem: refusal === null ? problem : { ...saveProblem(refusal), isConflict: problem.isConflict } });
        return;
      }
      await save(take, take.recording);
    },
    useAgain: async (saved, problem) => {
      const refusal = await prepareAgain(problem);
      if (refusal !== null) {
        happen({ kind: 'use_failed', problem: saveProblem(refusal) });
        return;
      }
      await putInUse(saved);
    },
  };
}
