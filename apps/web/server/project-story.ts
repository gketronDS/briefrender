// The story of one project, from the question who is watching to the first cut. It does one piece
// of work at a time and remembers how the latest went, so a page that is opened later, or a second
// tab, finds a run that is going on. story-pages.ts answers the requests; story-step.ts does what a
// step needs.
//
// No proposal is started twice. Each price carries a `turn`, and every proposal that starts uses the
// turn up. So a second press, a second tab with the same price on it, or a request that a browser
// sends again after a lost answer comes with an old turn and is refused. After the app was ended, a
// page is refused by its token. Only a new price, and a press on it, can start another run.
import type { CliIo } from '../../cli/src/cli.ts';
import { interruptedExitCode } from '../../cli/src/plan-command.ts';
import type { InterruptSignal } from '../../cli/src/plan-command.ts';
import type { Refusal } from '../../script-editor/script-types.ts';
import { makeFromStory, writeWords } from './make-video.ts';
import type { MakingProgress, MakingTools, RunCommand } from './make-video.ts';
import { createMaking, sentencesOf } from './making.ts';
import type { MakingStep } from './new-video-types.ts';
import { ProjectStoreProblem } from './project-store.ts';
import type { Principal, ProjectStore } from './project-store.ts';
import { approveStoryIn, changeStoryIn, findProposalProblem, noPaidReason, priceStory, readStoryFiles, refusalReply, runProposal } from './story-step.ts';
import type { StoryTools } from './story-step.ts';
import type { ApproveBody, ProposeBody, StoryDoneReply, StoryFiles, StoryPageReply, StoryPriceReply, StoryQuestion, StoryRefusalReply, StoryRunView } from './story-types.ts';

export interface ProjectStoryOptions {
  id: string;
  store: ProjectStore;
  principal: Principal;
  runCommand: RunCommand;
  tools: StoryTools;
  terminal: CliIo;
  // Shared by all projects: one paid run at a time, as docs/web-app.md says. Tracing does not need
  // this limit.
  paidRuns: { isRunning: boolean };
  // Runs work that replaces a video while the video's editor does nothing else.
  inEditorTurn: <Result>(work: () => Promise<Result>) => Promise<Result | Refusal>;
}

export interface ProjectStory {
  page(): Promise<StoryPageReply>;
  price(question: StoryQuestion): Promise<StoryPriceReply>;
  // These three answer when the work has begun; page() says how it goes on.
  propose(body: ProposeBody): Promise<StoryDoneReply>;
  approve(body: ApproveBody): Promise<StoryDoneReply>;
  keepSlides(): Promise<StoryDoneReply>;
  change(revision: number, changes: unknown): Promise<StoryDoneReply>;
  stop(): StoryDoneReply;
  // Takes no new work, stops a paid run and waits for what has begun, also until the run's trace was
  // sent, which takes at most 10 seconds. Gives the exit code.
  end(signal: InterruptSignal): Promise<number>;
}

const BUSY = refusalReply('busy', 'Something else is still being done for this video. Wait until it has ended. Nothing was done.');
const ENDING = refusalReply('busy', 'The app is ending. Nothing was done.');
const OTHER_PAID_RUN = refusalReply('busy', 'The story of another video is being written. Wait until it is finished. Nothing was sent.');
const PRICE_USED = refusalReply('price_used', 'A story was already asked for with this price, perhaps in another tab. Nothing more was sent.');
const REPLACES_VIDEO = refusalReply('would_replace_video', 'There is a video already. Making it again replaces its slides and its words, also the words you changed in the editor. Audio that no longer fits has to be made again.');
const NO_PICTURES = 'This video has no pictures of its slides: they could not be drawn when the source was read. LibreOffice and pdftoppm do that. Without the pictures it cannot be played; its words can be read and changed.';

// For the terminal: after Ctrl-C there is no page any more that could say it.
function stoppedLine(title: string, run: StoryRunView): string {
  const cost = run.state === 'ended' && run.cost !== null && run.cost !== 'unknown' ? `may have cost up to ${run.cost.atMost}` : 'cost nothing, because nothing was sent';
  return `The story of ${title} was stopped. It ${cost}.`;
}

export function createProjectStory({ id, store, principal, runCommand, tools, terminal, paidRuns, inEditorTurn }: ProjectStoryOptions): ProjectStory {
  let currentWork: Promise<unknown> | null = null;
  let isEnding = false;
  let turn = 0;
  let run: StoryRunView = { state: 'none' };
  let runStartedAt = 0;
  let stopper: AbortController | null = null;
  const making = createMaking(terminal);

  function isWorking(): boolean {
    return run.state === 'running' || making.view().state === 'running';
  }

  function refusalOf(error: unknown): StoryRefusalReply {
    return { ok: false, reason: 'refused', messages: sentencesOf(terminal, error) };
  }

  // Runs `work` alone. The answer is ready when `work` calls `accept` or ends, whichever is first.
  // currentWork is set before anything is awaited, so of two requests only one gets to work.
  function begin(work: (folder: string, accept: () => void) => Promise<StoryRefusalReply | null>): Promise<StoryDoneReply> {
    if (currentWork !== null || isEnding) {
      return Promise.resolve(isEnding ? ENDING : BUSY);
    }
    return new Promise((resolve) => {
      const accept = () => resolve({ ok: true });
      currentWork = store
        .change(principal, id, (folder) => work(folder, accept))
        .then((refusal) => resolve(refusal ?? { ok: true }), (error: unknown) => resolve(refusalOf(error)))
        .finally(() => (currentWork = null));
    });
  }

  // How the last run ended is of no use any more once something new is done.
  function forgetEnded(): void {
    run = { state: 'none' };
    making.forget();
  }

  function runView(): StoryRunView {
    return run.state === 'running' ? { ...run, seconds: Math.floor((performance.now() - runStartedAt) / 1000) } : run;
  }

  let title = '';
  async function readFiles(): Promise<StoryFiles> {
    const project = await store.open(principal, id);
    if (project === null) {
      throw new ProjectStoreProblem('This project cannot be opened any more. Go back to all projects to see why.');
    }
    title = project.title;
    return readStoryFiles(project.folder, project.state);
  }

  async function page(): Promise<StoryPageReply> {
    const noPaid = await noPaidReason(tools);
    // While work goes on the files are changing, and a page that asks again and again should not
    // read them all. Without work they are always in the answer: the page then stops asking.
    let files: StoryFiles | null = null;
    while (!isWorking() && files === null) {
      const before = [run, making.view()];
      try {
        files = await readFiles();
      } catch (error) {
        return refusalOf(error);
      }
      // Work began or ended meanwhile, so these may be the files from before it.
      if (before[0] !== run || before[1] !== making.view()) {
        files = null;
      }
    }
    return { ok: true, title, files, run: runView(), making: making.view(), turn, noPaidReason: noPaid };
  }

  async function price(question: StoryQuestion): Promise<StoryPriceReply> {
    // A price that is worked out during a run would outlive it.
    if (currentWork !== null) {
      return BUSY;
    }
    const pricedTurn = turn;
    try {
      const project = await store.open(principal, id);
      const priced = project === null ? refusalReply('refused', 'This project cannot be opened any more.') : await priceStory(project.folder, question, tools);
      return 'ok' in priced ? priced : { ok: true, price: { ...priced, turn: pricedTurn } };
    } catch (error) {
      return refusalOf(error);
    }
  }

  // Never rejects: how it ended is in `run`.
  async function runToItsEnd(folder: string, body: ProposeBody, signal: AbortSignal): Promise<void> {
    const isPaid = body.digest !== null;
    try {
      run = await runProposal(folder, (await store.open(principal, id))?.title ?? '', body, tools, signal);
    } catch (error) {
      run = { state: 'ended', isPaid, result: 'failed', messages: sentencesOf(terminal, error), cost: isPaid ? 'unknown' : null };
    }
  }

  function propose(body: ProposeBody): Promise<StoryDoneReply> {
    const isPaid = body.digest !== null;
    return begin(async (folder, accept) => {
      const problem = body.turn === turn ? await findProposalProblem(folder, body, tools) : PRICE_USED;
      if (problem !== null || isEnding) {
        return problem ?? ENDING;
      }
      if (isPaid && paidRuns.isRunning) {
        return OTHER_PAID_RUN;
      }
      // From here to the start of the run nothing is awaited.
      turn += 1;
      paidRuns.isRunning ||= isPaid;
      stopper = new AbortController();
      runStartedAt = performance.now();
      making.forget();
      run = { state: 'running', isPaid, isStopping: false, seconds: 0 };
      accept();
      await runToItsEnd(folder, body, stopper.signal);
      stopper = null;
      if (isPaid) {
        paidRuns.isRunning = false;
      }
      return null;
    });
  }

  function stop(): StoryDoneReply {
    if (stopper === null || run.state !== 'running') {
      return refusalReply('refused', 'Nothing is being written, so there is nothing to stop.');
    }
    run = { ...run, isStopping: true };
    stopper.abort();
    return { ok: true };
  }

  async function makeCut(files: StoryFiles, steps: MakingStep[], make: (making: MakingTools) => Promise<{ sceneTitles: string[] }>): Promise<void> {
    await making.run({ title, sourceName: files.sourceName, steps }, async (progress: MakingProgress) => {
      const { sceneTitles } = await make({ ...progress, runCommand });
      return { title, projectId: id, made: 'video', sceneTitles };
    });
  }

  function approve({ revision, replace }: ApproveBody): Promise<StoryDoneReply> {
    return begin((folder, accept) =>
      inEditorTurn(async () => {
        const files = await readFiles();
        // Pressed a second time, or in another tab: the video is there.
        if (files.video === 'of this story' && files.story?.revision === revision) {
          return null;
        }
        if (files.video !== 'none' && !replace.includes('would_replace_video')) {
          return REPLACES_VIDEO;
        }
        const problem = await approveStoryIn(folder, revision, replace.includes('would_replace_brief'));
        if (problem !== null) {
          return problem;
        }
        forgetEnded();
        const cut = makeCut(files, ['slides', 'scenes', 'words'], (making) => makeFromStory(making, folder));
        accept();
        await cut;
        return null;
      }),
    );
  }

  function keepSlides(): Promise<StoryDoneReply> {
    return begin(async (folder, accept) => {
      const files = await readFiles();
      if (!files.canKeepSlides) {
        return refusalReply('refused', 'There is a video already, or a story was approved, so the slides were not used again. Nothing was done.');
      }
      forgetEnded();
      const cut = makeCut(files, ['scenes', 'words'], (making) => {
        if (!files.slidesHavePictures) {
          making.onNoPictures(NO_PICTURES);
        }
        return writeWords(making, folder);
      });
      accept();
      await cut;
      return null;
    });
  }

  function change(revision: number, changes: unknown): Promise<StoryDoneReply> {
    return begin(async (folder) => {
      const problem = await changeStoryIn(folder, revision, changes);
      if (problem === null) {
        forgetEnded();
      }
      return problem;
    });
  }

  async function end(signal: InterruptSignal): Promise<number> {
    isEnding = true;
    const isPaidRunning = run.state === 'running' && run.isPaid;
    stopper?.abort();
    await currentWork;
    if (!isPaidRunning || run.state !== 'ended') {
      return 0;
    }
    const wasStopped = run.result === 'stopped';
    if (wasStopped) {
      terminal.stdout.write(`${stoppedLine(title, run)}\n`);
    }
    // No page can show these any more, such as that the trace did not arrive.
    terminal.stdout.write(run.messages.map((message) => `${message}\n`).join(''));
    return wasStopped ? interruptedExitCode(signal) : 0;
  }

  return { page, price, propose, approve, keepSlides, change, stop, end };
}
