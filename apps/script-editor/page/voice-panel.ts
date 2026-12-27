// The "Remake voice" part of the page. A paid voice takes two clicks on two buttons: the first
// shows what would be sent and what it costs at most, and only the second, which names that
// amount, sends it. The server and the voice command check the approval again.
import type { Refusal, ScriptView, VoicePreviewReply, VoiceRunView } from '../script-types.ts';
import { findElement, makeElement, showLines } from './make-element.ts';
import { makeFreeVoice, previewVoice, readVoiceRun, sendVoice } from './server-calls.ts';

// What the panel needs of the rest of the page.
export interface VoicePanelHost {
  // Runs one piece of work with the page's buttons turned off, and shows a refusal.
  work(doing: string, work: () => Promise<string | Refusal>): Promise<void>;
  // The fingerprint of the plan on the page, or null (with a message) while there is unsaved text.
  savedPlan(): string | null;
  // Reads the script again, because the audio changed.
  reload(): Promise<void>;
}

export interface VoicePanel {
  update(view: ScriptView): void;
  // For a page that was opened or reloaded while a run was going on.
  followRun(): Promise<void>;
  goTo(): void;
}

type PaidPreview = Extract<VoicePreviewReply, { kind: 'preview' }>;

const POLL_EVERY_MS = 1_000;

export function makeVoicePanel(host: VoicePanelHost): VoicePanel {
  const section = findElement('voice', HTMLElement);
  const heading = findElement('voice-heading', HTMLElement);
  const paidForm = findElement('paid-voice', HTMLFormElement);
  const freePart = findElement('free-voice', HTMLElement);
  const voiceId = findElement('voice-id', HTMLInputElement);
  const model = findElement('voice-model', HTMLSelectElement);
  const approval = findElement('approval', HTMLElement);
  const approveButton = findElement('approve', HTMLButtonElement);
  const runPart = findElement('voice-run', HTMLElement);
  const runHeading = findElement('voice-run-heading', HTMLElement);
  const runLines = findElement('voice-run-lines', HTMLElement);

  let hasKey = false;
  let isFilledIn = false;
  // What the approve button would send. Null whenever no current preview is on the page.
  let shownPreview: { voice: string; model: string; fingerprint: string; digest: string } | null = null;

  function chosenDriver(): string {
    return section.querySelector<HTMLInputElement>('input[name="driver"]:checked')?.value ?? '';
  }

  function dropPreview(): void {
    shownPreview = null;
    approval.hidden = true;
  }

  function showPreview(preview: PaidPreview, choice: { voice: string; model: string; fingerprint: string }): void {
    shownPreview = { ...choice, digest: preview.digest };
    showLines(findElement('approval-lines', HTMLElement), preview.lines);
    findElement('no-key', HTMLElement).hidden = hasKey;
    approveButton.hidden = !hasKey;
    const scenes = preview.sceneCount === 1 ? '1 scene' : `${preview.sceneCount} scenes`;
    approveButton.textContent = `Send ${scenes} to ElevenLabs for at most ${preview.maxCost}`;
    approval.hidden = false;
    // After the page's buttons are turned on again; see `work` in main.ts.
    setTimeout(() => {
      findElement('approval-heading', HTMLElement).focus({ preventScroll: true });
      approval.scrollIntoView({ block: 'nearest' });
    });
  }

  function showRun(text: string, lines: string[]): void {
    runHeading.textContent = text;
    showLines(runLines, lines);
    runPart.hidden = false;
  }

  // Asks until the run has ended. The run goes on without the page.
  async function waitForRun(): Promise<string | Refusal> {
    showRun('Making the audio…', ['You can keep typing; you can save again when this has ended.']);
    while (true) {
      const run: VoiceRunView | Refusal = await readVoiceRun();
      if ('ok' in run) {
        showRun('It is not known how this run ended', ['The terminal and voice-cost.json in the job folder show what was sent.']);
        return run;
      }
      if (run.state === 'finished') {
        showFinished(run);
        await host.reload();
        return run.succeeded ? 'The audio is ready.' : 'The voice run did not finish. See what it says under “Remake voice”.';
      }
      if (run.state === 'none') {
        return 'No voice run is going on.';
      }
      await new Promise((resolve) => setTimeout(resolve, POLL_EVERY_MS));
    }
  }

  function showFinished(run: Extract<VoiceRunView, { state: 'finished' }>): void {
    showRun(run.succeeded ? 'The voice run is finished' : 'The voice run did not finish', run.lines);
  }

  async function preview(): Promise<void> {
    dropPreview();
    const fingerprint = host.savedPlan();
    if (fingerprint === null) {
      return;
    }
    const choice = { voice: voiceId.value.trim(), model: model.value, fingerprint };
    await host.work('Working out what would be sent…', async () => {
      const reply = await previewVoice({ base_fingerprint: fingerprint, voice: choice.voice, model: choice.model });
      if (!reply.ok) {
        return reply;
      }
      if (reply.kind === 'complete') {
        showRun('Nothing had to be sent', reply.lines);
        await host.reload();
        return 'Every scene has its audio already.';
      }
      showPreview(reply, choice);
      return 'The cost is shown. Nothing has been sent yet.';
    });
  }

  async function approve(): Promise<void> {
    const approved = shownPreview;
    // Taken off the page before anything is sent: a second click finds nothing to approve.
    dropPreview();
    if (approved === null) {
      return;
    }
    heading.focus({ preventScroll: true });
    await host.work('Sending to ElevenLabs…', async () => {
      const { fingerprint, ...choice } = approved;
      const started = await sendVoice({ base_fingerprint: fingerprint, ...choice });
      return started.ok ? waitForRun() : started;
    });
  }

  async function makeFree(): Promise<void> {
    const driver = chosenDriver();
    const fingerprint = host.savedPlan();
    if (fingerprint === null || (driver !== 'say' && driver !== 'silence')) {
      return;
    }
    await host.work('Making the audio…', async () => {
      const started = await makeFreeVoice({ base_fingerprint: fingerprint, driver });
      return started.ok ? waitForRun() : started;
    });
  }

  function showChosenDriver(): void {
    const isPaid = chosenDriver() === 'elevenlabs';
    paidForm.hidden = !isPaid;
    freePart.hidden = isPaid;
    dropPreview();
  }

  findElement('voice-choices', HTMLFieldSetElement).addEventListener('change', showChosenDriver);
  // Another voice or model is another cost, so the old preview goes.
  paidForm.addEventListener('input', dropPreview);
  paidForm.addEventListener('submit', (event) => {
    event.preventDefault();
    void preview();
  });
  approveButton.addEventListener('click', () => void approve());
  findElement('cancel-approval', HTMLButtonElement).addEventListener('click', () => {
    dropPreview();
    findElement('preview', HTMLButtonElement).focus();
  });
  findElement('make-free', HTMLButtonElement).addEventListener('click', () => void makeFree());

  function update(view: ScriptView): void {
    if (shownPreview !== null && shownPreview.fingerprint !== view.fingerprint) {
      dropPreview();
    }
    const problem = findElement('voice-file-problem', HTMLElement);
    problem.textContent = view.voiceFileProblem ?? '';
    problem.hidden = view.voiceFileProblem === null;
    hasKey = view.voice.hasKey;
    section.hidden = false;
    if (isFilledIn) {
      return;
    }
    // Once only, so that a voice id a person typed is never replaced.
    isFilledIn = true;
    findElement('say-choice', HTMLElement).hidden = !view.voice.freeDrivers.includes('say');
    voiceId.value = view.voice.voice;
    for (const offered of view.voice.models) {
      const option = makeElement('option', '', `${offered.id} ($${offered.usdPer1000Characters.toFixed(2)} per 1,000 characters)`);
      option.value = offered.id;
      model.append(option);
    }
    model.value = view.voice.model;
  }

  async function followRun(): Promise<void> {
    const run = await readVoiceRun();
    if ('ok' in run || run.state === 'none') {
      return;
    }
    if (run.state === 'finished') {
      showFinished(run);
      return;
    }
    await host.work('Making the audio…', waitForRun);
  }

  function goTo(): void {
    section.scrollIntoView();
    heading.focus({ preventScroll: true });
  }

  return { update, followRun, goTo };
}
