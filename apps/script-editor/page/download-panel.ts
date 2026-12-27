// "Download your video" in the inspector: it is about the whole video, not about one scene. The
// server makes the file and says whether the one there is still is the video on the page.
import type { AudioView, DownloadReply, DownloadView, Refusal, ScriptView, VideoFileView, VideoRunView } from '../script-types.ts';
import { contentsSentence, fileDetails, fileSummary, outdatedSentence, prepareLabel } from './download-words.ts';
import { findElement, showLines } from './make-element.ts';
import { askForNewest } from './player/newest-answer.ts';
import { clockText } from './scene-times.ts';
import { prepareVideo, readDownload, readVideoRun, stopVideo } from './server-calls.ts';
import type { VoicePanelHost } from './voice-panel.ts';

export type DownloadPanelHost = Omit<VoicePanelHost, 'reload'>;

export interface DownloadPanel {
  // The page shows this plan and its audio now.
  update(view: ScriptView): void;
  // Called whenever anything on the page changed.
  showButtons(): void;
  // For a page that was opened or reloaded while a video was being made.
  followRun(): Promise<void>;
}

const POLL_EVERY_MS = 1_000;
// So many answers in a row may get lost before the page stops asking how far the video is.
const MAX_LOST_ANSWERS = 5;
const READY = 'Your video is ready to download.';
const OTHER_PLAN: Refusal = {
  ok: false,
  reason: 'conflict',
  messages: ['Something else changed plan.json after this page read it, so a video file may not be what you see here.'],
};

export function makeDownloadPanel(host: DownloadPanelHost): DownloadPanel {
  const section = findElement('download', HTMLElement);
  const filePart = findElement('download-file', HTMLElement);
  const nextPart = findElement('download-next', HTMLElement);
  const runPart = findElement('download-run', HTMLElement);
  const runHeading = findElement('download-run-heading', HTMLElement);
  const runTime = findElement('download-run-time', HTMLElement);
  const problemPart = findElement('download-problem', HTMLElement);
  const unsavedNote = findElement('download-unsaved', HTMLElement);
  const prepareButton = findElement('prepare-download', HTMLButtonElement);
  const stopButton = findElement('stop-download', HTMLButtonElement);

  // What the server said last; null until it has answered.
  let download: DownloadView | null = null;
  let audioStates: AudioView['state'][] = [];
  let isRunning = false;

  function showText(id: string, text: string | null): void {
    const element = findElement(id, HTMLElement);
    element.textContent = text ?? '';
    element.hidden = text === null;
  }

  function showFile(file: VideoFileView, { next }: DownloadView): void {
    showText('download-outdated', outdatedSentence(file, next));
    showText('download-summary', fileSummary(file));
    showText('download-details', fileDetails(file));
    findElement('download-link', HTMLAnchorElement).href = file.url;
    const captionsLink = findElement('download-captions', HTMLAnchorElement);
    captionsLink.hidden = file.captionsUrl === null;
    captionsLink.href = file.captionsUrl ?? '';
  }

  function show(): void {
    runPart.hidden = !isRunning;
    filePart.hidden = isRunning || download === null || download.file === null;
    nextPart.hidden = isRunning || download === null;
    showButtons();
    if (download === null) {
      return;
    }
    const { file, next } = download;
    if (file !== null) {
      showFile(file, download);
    }
    showText('download-contents', contentsSentence(next, audioStates));
    showLines(findElement('download-reasons', HTMLElement), next.state === 'ready' ? [] : next.problems);
    prepareButton.hidden = next.state === 'refused';
    prepareButton.textContent = prepareLabel(next, file !== null);
    // The one red button is the next step: preparing, or downloading what is ready.
    prepareButton.classList.toggle('primary', file === null);
    findElement('download-replaces', HTMLElement).hidden = file === null || next.state === 'refused';
  }

  function showButtons(): void {
    const problem = host.unsavedProblem();
    showText('download-unsaved', problem);
    prepareButton.disabled = host.isWorking() || problem !== null;
  }

  const askForDownload = askForNewest<DownloadReply>(readDownload, (reply) => {
    // Closed meanwhile. A save may have followed too, and opening the part asks again.
    if (!section.checkVisibility()) {
      return;
    }
    const problem = reply.ok ? findOtherPlan(reply.download) : reply;
    download = reply.ok && problem === null ? reply.download : null;
    show();
    if (problem !== null) {
      showProblem(problem);
    }
  });

  // The server compares the file with plan.json. When that is not the plan on this page, its answer
  // says nothing about what the person sees.
  function findOtherPlan({ fingerprint }: DownloadView): Refusal | null {
    return fingerprint === null || fingerprint === host.fingerprint() ? null : OTHER_PLAN;
  }

  // Reading the state compares every file of the video, so it is read only while someone looks.
  async function refresh(): Promise<void> {
    if (section.checkVisibility() && !isRunning) {
      await askForDownload();
    }
  }

  function showProblem(refusal: Refusal): void {
    const isConflict = refusal.reason === 'conflict';
    if (!section.checkVisibility()) {
      host.showRefusal(refusal);
    } else if (isConflict) {
      host.showConflict();
    }
    showLines(findElement('download-problem-lines', HTMLElement), refusal.messages);
    findElement('download-load-plan', HTMLButtonElement).hidden = !isConflict;
    problemPart.hidden = false;
    problemPart.scrollIntoView({ block: 'nearest' });
  }

  function showRunning(run: Extract<VideoRunView, { state: 'running' }>): void {
    runTime.textContent = `Running for ${clockText(run.seconds)}. This can take some minutes.`;
  }

  // Asks until the run has ended. The run goes on without the page.
  async function untilFinished(): Promise<Exclude<VideoRunView, { state: 'running' }> | Refusal> {
    let lostCount = 0;
    while (true) {
      const run: VideoRunView | Refusal = await readVideoRun();
      if ('ok' in run) {
        lostCount += 1;
        if (lostCount === MAX_LOST_ANSWERS) {
          return run;
        }
      } else if (run.state !== 'running') {
        return run;
      } else {
        lostCount = 0;
        showRunning(run);
      }
      await new Promise((resolve) => setTimeout(resolve, POLL_EVERY_MS));
    }
  }

  // `isFollowed`: the person has just started it here, so the focus goes along.
  async function waitForRun(isFollowed: boolean): Promise<string | Refusal> {
    const hadFile = download !== null && download.file !== null;
    isRunning = true;
    stopButton.disabled = false;
    stopButton.textContent = 'Stop';
    showRunning({ state: 'running', seconds: 0 });
    show();
    if (isFollowed) {
      runHeading.focus({ preventScroll: true });
    }
    const run = await untilFinished();
    const hasFocus = runPart.contains(document.activeElement);
    // Hidden with the focus in it, the part would keep the focus for a moment. Given up here, it goes
    // to the file below, or back to the button that was pressed.
    if (hasFocus && document.activeElement instanceof HTMLElement) {
      document.activeElement.blur();
    }
    isRunning = false;
    download = null;
    show();
    await refresh();
    return showEnd(run, hasFocus, hadFile);
  }

  function showEnd(run: Exclude<VideoRunView, { state: 'running' }> | Refusal, hasFocus: boolean, hadFile: boolean): string | Refusal {
    if ('ok' in run) {
      return run;
    }
    if (run.state === 'none' || run.result === 'stopped') {
      const isFileGone = hadFile && download !== null && download.file === null;
      return isFileGone ? 'Stopped. No video was made, and the earlier file is gone.' : 'Stopped. No video was made.';
    }
    if (run.result === 'failed') {
      return { ok: false, reason: 'refused', messages: run.lines };
    }
    showLines(findElement('download-notes', HTMLElement), run.lines);
    if (hasFocus && !filePart.hidden) {
      findElement('download-summary', HTMLElement).focus({ preventScroll: true });
    }
    if (!section.checkVisibility()) {
      return `${READY} Open “Download”.`;
    }
    return download === null ? 'A video was made, but perhaps not of what this page shows; see the message.' : READY;
  }

  async function prepare(): Promise<void> {
    if (download === null || download.next.state === 'refused' || host.unsavedProblem() !== null) {
      return;
    }
    const request = { base_fingerprint: host.fingerprint(), without_sound: download.next.state === 'only_without_sound' };
    problemPart.hidden = true;
    showLines(findElement('download-notes', HTMLElement), []);
    await host.work('Preparing the video…', async () => {
      const started = await prepareVideo(request);
      // The button that was pressed is off by now and has lost the focus. It may be somewhere else
      // already, such as in a scene's words, and then it stays there.
      const isFollowed = section.checkVisibility() && document.activeElement === document.body;
      return started.ok ? waitForRun(isFollowed) : started;
    }, showProblem);
  }

  async function stop(): Promise<void> {
    stopButton.disabled = true;
    stopButton.textContent = 'Stopping…';
    // A button that is off cannot hold the focus.
    runHeading.focus({ preventScroll: true });
    // Refused only when the video has just ended, and that is shown in a moment anyway.
    await stopVideo();
  }

  async function followRunning(): Promise<void> {
    await host.work('Preparing the video…', () => waitForRun(false), showProblem);
  }

  // Another tab may have started a video since this page was loaded.
  async function openPart(): Promise<void> {
    const run = await readVideoRun();
    if (!('ok' in run) && run.state === 'running' && !host.isWorking()) {
      await followRunning();
    } else {
      await refresh();
    }
  }

  prepareButton.addEventListener('click', () => void prepare());
  stopButton.addEventListener('click', () => void stop());
  findElement('download-load-plan', HTMLButtonElement).addEventListener('click', () => void host.loadCurrentPlan());
  // The inspector listens to the same button and heard the press first, so the part is open by now.
  findElement('open-download', HTMLButtonElement).addEventListener('click', () => void openPart());

  return {
    showButtons,
    update: (view) => {
      problemPart.hidden = true;
      audioStates = view.scenes.map((scene) => scene.audio.state);
      void refresh();
    },
    followRun: async () => {
      const run = await readVideoRun();
      if ('ok' in run || run.state === 'none') {
        return;
      }
      if (run.state === 'running') {
        await followRunning();
        return;
      }
      if (run.result === 'failed') {
        showLines(findElement('download-problem-lines', HTMLElement), run.lines);
        findElement('download-load-plan', HTMLButtonElement).hidden = true;
        problemPart.hidden = false;
      }
      host.say(run.result === 'done' ? 'The video was prepared: see “Download”.' : `The video was not made${run.result === 'stopped' ? ', because it was stopped' : ': see “Download”'}.`);
    },
  };
}
