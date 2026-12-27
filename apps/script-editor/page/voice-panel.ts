// The "Remake voice" part of the page. A paid voice takes two clicks on two buttons: the first
// shows what would be sent and what it costs at most, and only the second, which names that
// amount, sends it. The server and the voice command check the approval again.
import type { Refusal, ScriptView, VoicePreviewReply, VoiceRunView } from '../script-types.ts';
import { findElement, makeElement, showLines } from './make-element.ts';
import { makePressGuard } from './press-guard.ts';
import { makeFreeVoice, previewVoice, readVoiceRun, sendVoice } from './server-calls.ts';

// What the panel needs of the rest of the page.
export interface VoicePanelHost {
  // Runs one piece of work with the page's buttons turned off.
  work(doing: string, task: () => Promise<string | Refusal>, showProblem: (refusal: Refusal) => void): Promise<void>;
  // Why the voice would not get everything on the page, or null when it would.
  unsavedProblem(): string | null;
  // Whether a piece of work is going on.
  isWorking(): boolean;
  // Of the plan on the page.
  fingerprint(): string;
  // Shows, at the top of the page, that plan.json is another plan now.
  showConflict(): void;
  // Shows a refusal at the top of the page.
  showRefusal(refusal: Refusal): void;
  // Puts a sentence in the status line.
  say(sentence: string): void;
  loadCurrentPlan(): Promise<void>;
  // Reads the script again, because the audio changed.
  reload(): Promise<void>;
}

export interface VoicePanel {
  update(view: ScriptView): void;
  // For a page that was opened or reloaded while a run was going on.
  followRun(): Promise<void>;
  goTo(): void;
  // Turns the button that spends money on or off. Called whenever anything on the page changed.
  showApproveButton(): void;
}

type PaidPreview = Extract<VoicePreviewReply, { kind: 'preview' }>;

const WHERE_IT_SAYS_MORE = 'See what it says under “Narration”, “Remake voice”.';

const POLL_EVERY_MS = 1_000;

// The button that spends money does nothing for this long after it appears or is turned on. A press
// that starts meanwhile, by pointer or by key, starts the time again and never sends, however long it
// lasts. So the second tap of a double tap, or an impatient one, cannot send, wherever the button is.
const HOLD_APPROVAL_MS = 1_500;

// The rule of the voice command (ELEVENLABS_VOICE_ID); the server checks it again.
const VOICE_ID = /^[A-Za-z0-9_-]{1,64}$/;

export function makeVoicePanel(host: VoicePanelHost): VoicePanel {
  const section = findElement('voice', HTMLElement);
  const heading = findElement('voice-heading', HTMLElement);
  const paidForm = findElement('paid-voice', HTMLFormElement);
  const freePart = findElement('free-voice', HTMLElement);
  const voiceId = findElement('voice-id', HTMLInputElement);
  const model = findElement('voice-model', HTMLSelectElement);
  const approval = findElement('approval', HTMLElement);
  const approveButton = findElement('approve', HTMLButtonElement);
  const approveNote = findElement('approve-note', HTMLElement);
  const voiceIdProblem = findElement('voice-id-problem', HTMLElement);
  const problemPart = findElement('voice-problem', HTMLElement);
  const runPart = findElement('voice-run', HTMLElement);
  const runHeading = findElement('voice-run-heading', HTMLElement);
  const runLines = findElement('voice-run-lines', HTMLElement);

  let hasKey = false;
  let isFilledIn = false;
  // What the approve button would send. Null whenever no current preview is on the page.
  let shownPreview: { voice: string; model: string; fingerprint: string; digest: string } | null = null;
  // Set while the approve button is held back; see HOLD_APPROVAL_MS.
  let holdTimer: number | undefined;
  let wasBlocked = false;
  const pressGuard = makePressGuard();

  function chosenDriver(): string {
    return section.querySelector<HTMLInputElement>('input[name="driver"]:checked')?.value ?? '';
  }

  function dropPreview(): void {
    shownPreview = null;
    approval.hidden = true;
  }

  // ── The button that spends money ───────────────────────────────────────────

  function holdApproval(): void {
    clearTimeout(holdTimer);
    pressGuard.turnOff();
    holdTimer = window.setTimeout(() => {
      holdTimer = undefined;
      pressGuard.turnOn(performance.now());
      showApproveButton();
    }, HOLD_APPROVAL_MS);
    showApproveButton();
  }

  // What keeps the button off for as long as it lasts, or null.
  function whyApprovalIsBlocked(): string | null {
    if (host.unsavedProblem() !== null) {
      return 'The button is off, because the page has text that is not saved, and it would send the earlier words. Save first, then show the cost again.';
    }
    return host.isWorking() ? 'The button is off until the page has finished what it is doing.' : null;
  }

  // Why the button does nothing now, or null when it would send.
  function whyApprovalIsOff(): string | null {
    const blocked = whyApprovalIsBlocked();
    if (blocked !== null) {
      return blocked;
    }
    return holdTimer === undefined ? null : 'Read what will be sent. The button turns on in a moment.';
  }

  function showApproveButton(): void {
    const isBlocked = whyApprovalIsBlocked() !== null;
    const isTurnedOnAgain = wasBlocked && !isBlocked;
    wasBlocked = isBlocked;
    if (isTurnedOnAgain) {
      // Calls this function again.
      holdApproval();
      return;
    }
    const reason = whyApprovalIsOff();
    // Not `disabled`, which main.ts sets for the other buttons: a press must be noticed also while the
    // button is off, or a press that began then could count when it ends.
    approveButton.setAttribute('aria-disabled', String(reason !== null));
    const note = hasKey ? (reason ?? 'This button sends the words, and ElevenLabs charges for them.') : '';
    // Only when it changed, so that a screen reader does not say it again at each letter typed.
    if (approveNote.textContent !== note) {
      approveNote.textContent = note;
    }
  }

  function startPress(now: number): void {
    pressGuard.start(now);
    if (whyApprovalIsOff() !== null) {
      holdApproval();
    }
  }

  // ── Problems, shown where the person is looking ────────────────────────────

  function showProblem(refusal: Refusal): void {
    const isConflict = refusal.reason === 'conflict';
    if (!section.checkVisibility()) {
      // Another part is open, or none, so nobody would see it here alone.
      host.showRefusal(refusal);
    } else if (isConflict) {
      host.showConflict();
    }
    showLines(findElement('voice-problem-lines', HTMLElement), refusal.messages);
    findElement('voice-load-plan', HTMLButtonElement).hidden = !isConflict;
    problemPart.hidden = false;
    problemPart.scrollIntoView({ block: 'nearest' });
  }

  // True, with a message, when there is text that the voice would not get.
  function isStoppedByUnsavedText(): boolean {
    const problem = host.unsavedProblem();
    if (problem !== null) {
      showProblem({ ok: false, reason: 'refused', messages: [problem] });
    }
    return problem !== null;
  }

  function isVoiceIdUsable(): boolean {
    const id = voiceId.value.trim();
    const isUsable = VOICE_ID.test(id);
    voiceIdProblem.textContent = id === '' ? 'Fill in a voice id first.' : 'A voice id has only letters, digits, hyphens and underscores.';
    voiceIdProblem.hidden = isUsable;
    voiceId.setAttribute('aria-invalid', String(!isUsable));
    if (!isUsable) {
      voiceId.focus();
    }
    return isUsable;
  }

  function showPreview(preview: PaidPreview, choice: { voice: string; model: string; fingerprint: string }): void {
    shownPreview = { ...choice, digest: preview.digest };
    showLines(findElement('approval-lines', HTMLElement), preview.lines);
    findElement('no-key', HTMLElement).hidden = hasKey;
    approveButton.hidden = !hasKey;
    const scenes = preview.sceneCount === 1 ? '1 scene' : `${preview.sceneCount} scenes`;
    approveButton.textContent = `Send ${scenes} to ElevenLabs for at most ${preview.maxCost}`;
    approval.hidden = false;
    holdApproval();
    // The page is not scrolled: that could bring the approve button under a finger that is about to
    // tap again. The focus moves, so that a keyboard or a screen reader goes on from here;
    // but not away from a scene's words, where the next letters would be lost.
    if (!(document.activeElement instanceof HTMLTextAreaElement)) {
      findElement('approval-heading', HTMLElement).focus({ preventScroll: true });
    }
  }

  function showRun(text: string, lines: string[]): void {
    runHeading.textContent = text;
    showLines(runLines, lines);
    runPart.hidden = false;
  }

  // Asks until the run has ended. The run goes on without the page.
  async function waitForRun(whenDone: string): Promise<string | Refusal> {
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
        return run.succeeded ? whenDone : `The voice run did not finish. ${WHERE_IT_SAYS_MORE}`;
      }
      if (run.state === 'none') {
        return 'No voice run is going on.';
      }
      await new Promise((resolve) => setTimeout(resolve, POLL_EVERY_MS));
    }
  }

  function showFinished(run: Extract<VoiceRunView, { state: 'finished' }>): void {
    showRun(run.succeeded ? 'The voice run is finished' : 'The voice run did not finish', run.lines);
    // Only for a person who is still here, not for one who types in a scene meanwhile.
    if (section.contains(document.activeElement)) {
      runPart.scrollIntoView({ block: 'nearest' });
    }
  }

  // Whether the form still says what the server was asked about.
  function isStillChosen(asked: { voice: string; model: string }): boolean {
    return chosenDriver() === 'elevenlabs' && voiceId.value.trim() === asked.voice && model.value === asked.model;
  }

  async function preview(): Promise<void> {
    dropPreview();
    problemPart.hidden = true;
    if (!isVoiceIdUsable() || isStoppedByUnsavedText()) {
      return;
    }
    const fingerprint = host.fingerprint();
    const choice = { voice: voiceId.value.trim(), model: model.value, fingerprint };
    await host.work('Working out what would be sent…', async () => {
      const reply = await previewVoice({ base_fingerprint: fingerprint, voice: choice.voice, model: choice.model });
      if (!reply.ok) {
        return reply;
      }
      if (!isStillChosen(choice)) {
        if (reply.kind === 'complete') {
          // Nothing was sent, but voice.json now holds the audio of the earlier choice.
          await host.reload();
        }
        return 'You changed the voice or the model meanwhile, so the answer for the earlier choice is not shown. Nothing was sent.';
      }
      if (reply.kind === 'complete') {
        showRun('Nothing had to be sent', reply.lines);
        await host.reload();
        return 'Every scene has its audio already.';
      }
      showPreview(reply, choice);
      return 'The cost is shown below “Show scenes and cost”. Nothing has been sent yet.';
    }, showProblem);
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
      return started.ok ? waitForRun('The audio is ready.') : started;
    }, showProblem);
  }

  async function makeFree(): Promise<void> {
    const driver = chosenDriver();
    problemPart.hidden = true;
    if ((driver !== 'say' && driver !== 'silence') || isStoppedByUnsavedText()) {
      return;
    }
    const fingerprint = host.fingerprint();
    await host.work('Making the audio…', async () => {
      const started = await makeFreeVoice({ base_fingerprint: fingerprint, driver });
      return started.ok ? waitForRun(driver === 'silence' ? 'The silent audio is ready. Nobody speaks in it.' : 'The audio is ready.') : started;
    }, showProblem);
  }

  function showChosenDriver(): void {
    const isPaid = chosenDriver() === 'elevenlabs';
    paidForm.hidden = !isPaid;
    freePart.hidden = isPaid;
    findElement('make-free', HTMLButtonElement).textContent = chosenDriver() === 'silence' ? 'Make silent audio' : 'Make audio with the voice of this Mac';
    dropPreview();
  }

  findElement('voice-choices', HTMLFieldSetElement).addEventListener('change', showChosenDriver);
  // Another voice or model is another cost, so the old preview goes.
  paidForm.addEventListener('input', dropPreview);
  paidForm.addEventListener('submit', (event) => {
    event.preventDefault();
    void preview();
  });
  approveButton.addEventListener('pointerdown', (event) => startPress(event.timeStamp));
  approveButton.addEventListener('keydown', (event) => {
    if (event.key !== 'Enter' && event.key !== ' ') {
      return;
    }
    if (event.repeat) {
      // Each repeat of Enter would be a click of its own.
      event.preventDefault();
      return;
    }
    startPress(event.timeStamp);
  });
  approveButton.addEventListener('click', (event) => {
    // Asked first in any case, because it also ends the press.
    // detail counts the clicks of a finger or a mouse; it is 0 for a key and for a click made by a program.
    const isWholePress = pressGuard.end(event.timeStamp, event.detail > 0);
    if (isWholePress && whyApprovalIsOff() === null) {
      void approve();
    } else {
      // The note under the button then says why nothing happened.
      holdApproval();
    }
  });
  voiceId.addEventListener('input', () => {
    voiceIdProblem.hidden = true;
    voiceId.removeAttribute('aria-invalid');
  });
  findElement('voice-load-plan', HTMLButtonElement).addEventListener('click', () => void host.loadCurrentPlan());
  findElement('cancel-approval', HTMLButtonElement).addEventListener('click', () => {
    dropPreview();
    findElement('preview', HTMLButtonElement).focus();
  });
  findElement('make-free', HTMLButtonElement).addEventListener('click', () => void makeFree());

  function showFileProblem(id: string, sentence: string | null): void {
    const place = findElement(id, HTMLElement);
    place.textContent = sentence ?? '';
    place.hidden = sentence === null;
  }

  function update(view: ScriptView): void {
    // Whatever went wrong was said about the plan or the audio as they were.
    problemPart.hidden = true;
    const hasAudio = view.scenes.some((scene) => scene.audio.state !== 'none' && scene.audio.state !== 'no_words');
    const action = hasAudio ? 'Remake voice' : 'Make voice';
    heading.textContent = `${action} for the whole video`;
    findElement('go-to-voice', HTMLButtonElement).textContent = action;
    if (shownPreview !== null && shownPreview.fingerprint !== view.fingerprint) {
      dropPreview();
    }
    showFileProblem('voice-file-problem', view.voiceFileProblem);
    showFileProblem('takes-problem', view.takesProblem);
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
      host.say(`Voice run ${run.succeeded ? 'finished' : 'not finished'}: see “Remake voice”.`);
      return;
    }
    await host.work('Making the audio…', () => waitForRun('The audio is ready.'), showProblem);
  }

  // Called when the voice has just been opened in the inspector.
  function goTo(): void {
    // The button that spends money may have come under a finger that is about to tap again.
    if (shownPreview !== null) {
      holdApproval();
    }
    heading.focus({ preventScroll: true });
  }

  return { update, followRun, goTo, showApproveButton };
}
