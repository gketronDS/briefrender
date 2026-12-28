// Brings a recording to the server and puts it in use. Each step ends in an event of take-flow.ts;
// nothing here is ever thrown away.
import type { Refusal, ScriptView } from '../../script-types.ts';
import { sendTake, useTake } from '../server-calls.ts';
import { mayUseByItself } from './take-flow.ts';
import type { FlowEvent, Problem, SavedTake, TakeEnd } from './take-flow.ts';
import { saveProblem, SCENE_IS_GONE, tooLargeProblem, useProblem } from './take-sentences.ts';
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
  // The editor knows by it that a recording is sent a second time.
  id: string;
  scene: TeleprompterScene;
  // Of the words on the screen when the recording began.
  wordsSha256: string;
  end: TakeEnd;
  // Known when the recorder has stopped.
  isSilent: boolean;
  // Null until the recorder has stopped.
  recording: Recording | null;
}

export interface TakeSaver {
  save(take: RecordedTake, recording: Recording): Promise<void>;
  // After a failure, which `problem` describes.
  saveAgain(take: RecordedTake, problem: Problem): Promise<void>;
  useAgain(saved: SavedTake, problem: Problem | null): Promise<void>;
}

// Saving a take of two minutes lasts a few seconds without a picture, and half a minute or more with
// one. The sentence that then appears says which it is.
const SLOW_SAVE_MS = 10_000;

export function makeTakeSaver(host: TakeRecorderHost, happen: (event: FlowEvent) => void): TakeSaver {
  async function save({ id, scene, wordsSha256, end, isSilent }: RecordedTake, recording: Recording): Promise<void> {
    if (host.sceneToRecord(scene.id) === null) {
      happen({ kind: 'save_failed', problem: SCENE_IS_GONE });
      return;
    }
    const tooLarge = tooLargeProblem(recording.content, recording.hasPicture);
    if (tooLarge !== null) {
      happen({ kind: 'save_failed', problem: tooLarge });
      return;
    }
    const reply = await sendTake({ ...recording, id, sceneId: scene.id, wordsSha256, fingerprint: host.fingerprint() });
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
      isSilent,
      isForTheseWords: takeNow?.forTheseWords ?? false,
      face: recording.hasPicture ? 'not_shown' : 'none',
      videoUrl: takeNow?.video?.url ?? null,
      notes: reply.notes,
    };
    happen({ kind: 'saved', saved });
    host.showView(reply.view);
    if (mayUseByItself(saved)) {
      happen({ kind: 'use_began' });
      await putInUse(saved);
    }
  }

  async function putInUse({ sceneId, number, face }: SavedTake): Promise<void> {
    const reply = await useTake({ base_fingerprint: host.fingerprint(), scene_id: sceneId, take: number, accept_other_words: false, show_face: true });
    if (!reply.ok) {
      happen({ kind: 'use_failed', problem: useProblem(reply) });
      return;
    }
    host.showView(reply.view);
    const isShown = reply.view.scenes.find(({ id }) => id === sceneId)?.face === 'shown';
    const faceNow = face === 'none' || !isShown ? face : 'shown';
    happen({ kind: 'used', face: faceNow, notes: reply.notes });
  }

  // The person must be able to keep the recording also when no answer comes.
  async function noticeSlowness(work: Promise<void>): Promise<void> {
    const timer = setTimeout(() => happen({ kind: 'save_is_slow' }), SLOW_SAVE_MS);
    try {
      await work;
    } finally {
      clearTimeout(timer);
    }
  }

  // Null when nothing stands in the way of another try.
  async function prepareAgain(problem: Problem | null): Promise<Refusal | null> {
    return problem?.remedy === 'load_plan' ? host.loadPlan() : null;
  }

  async function saveAgain(take: RecordedTake, problem: Problem): Promise<void> {
    const refusal = await prepareAgain(problem);
    if (refusal !== null || take.recording === null) {
      happen({ kind: 'save_failed', problem: refusal === null ? problem : { ...saveProblem(refusal), remedy: problem.remedy } });
      return;
    }
    await save(take, take.recording);
  }

  return {
    save: (take, recording) => noticeSlowness(save(take, recording)),
    saveAgain: (take, problem) => noticeSlowness(saveAgain(take, problem)),
    useAgain: async (saved, problem) => {
      const refusal = await prepareAgain(problem);
      if (refusal !== null) {
        happen({ kind: 'use_failed', problem: useProblem(refusal) });
        return;
      }
      await putInUse(saved);
    },
  };
}
