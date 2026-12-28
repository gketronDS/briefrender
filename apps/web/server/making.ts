// Follows one video at a time while it is made, so that a page can ask how far it is and how it
// ended. The pages "New video" and "Story" each have one of these.
import type { CliIo } from '../../cli/src/cli.ts';
import { fileSystemError } from '../../cli/src/plan-files.ts';
import { reportCrash } from '../../script-editor/server.ts';
import { MakingProblem } from './make-video.ts';
import type { MakingProgress } from './make-video.ts';
import type { MakingView, MakingWords, ReadyVideo } from './new-video-types.ts';
import { ProjectStoreProblem } from './project-store.ts';

// What is known before the work begins.
type StartWords = Omit<MakingWords, 'noPictures' | 'doing'>;

export interface Making {
  view(): MakingView;
  // Never rejects: how it ended is in the view.
  run(words: StartWords, work: (progress: MakingProgress) => Promise<ReadyVideo>): Promise<void>;
  // Forgets how the last one ended, when that is no longer of use.
  forget(): void;
}

// Sentences for the page. An error that nobody expected is shown in the terminal.
export function sentencesOf(terminal: CliIo, error: unknown): string[] {
  if (error instanceof MakingProblem) {
    return error.messages;
  }
  if (error instanceof ProjectStoreProblem) {
    return [error.message];
  }
  const code = fileSystemError(error)?.code;
  if (code !== undefined) {
    return [`The files of the video could not be written (${code}).`];
  }
  reportCrash(terminal, error);
  return ['The app failed because of an error in this program; the terminal shows it.'];
}

export function createMaking(terminal: CliIo): Making {
  let view: MakingView = { state: 'none' };

  async function run(words: StartWords, work: (progress: MakingProgress) => Promise<ReadyVideo>): Promise<void> {
    const [firstStep = 'source'] = words.steps;
    let latest: MakingView & { state: 'running' } = { ...words, noPictures: null, doing: null, state: 'running', step: firstStep };
    view = latest;
    const change = (changed: Partial<typeof latest>) => {
      latest = { ...latest, ...changed };
      view = latest;
    };
    try {
      const video = await work({
        onStep: (step) => change({ step, doing: null }),
        onNoPictures: (noPictures) => change({ noPictures }),
        onDoing: (doing) => change({ doing }),
      });
      view = { ...latest, ...video, state: 'ready' };
    } catch (error) {
      view = { ...latest, state: 'failed', messages: sentencesOf(terminal, error) };
    }
  }
  return { view: () => view, run, forget: () => (view = { state: 'none' }) };
}
