// Reads a job folder into what the page shows. It writes nothing. Every text from a file is made
// printable here, except the narration and a drawn slide's words, which must stay as they are.
import { basename } from 'node:path';
import type { Deck } from '../../packages/contracts/src/deck.ts';
import { printableSentence, quoted } from '../../packages/contracts/src/printable-text.ts';
import type { Scene, VideoPlan } from '../../packages/contracts/src/video-plan.ts';
import { RENDER_FPS } from '../../packages/contracts/src/render-manifest.ts';
import { MAX_SCENES } from '../../packages/render/src/render-issues.ts';
import { sceneTiming } from '../../packages/render/src/scene-timing.ts';
import type { SceneClip } from '../../packages/render/src/scene-timing.ts';
import { checkWithDeck } from '../cli/src/check-command.ts';
import { resultLines } from '../cli/src/check-summary.ts';
import { readDeckFile, readPlanFile } from '../cli/src/edit-files.ts';
import { measurePictures } from '../cli/src/job-manifest.ts';
import { DEFAULT_SPEECH_MODEL, SPEECH_PRICES } from '../media-executor/src/voice/elevenlabs/prices.ts';
import { narrationSha256 } from '../media-executor/src/voice/voice-file.ts';
import type { VoiceEntry } from '../media-executor/src/voice/voice-file.ts';
import { WORDS_PER_SECOND } from '../orchestrator/director/assemble.ts';
import { MAX_NARRATION_CHARACTERS } from '../orchestrator/director/fact-check-limits.ts';
import { checkPlanFitsDeck } from '../orchestrator/director/plan-edits.ts';
import { planFingerprint } from '../orchestrator/director/plan-fingerprint.ts';
import type { JobFileList } from './job-file-list.ts';
import { readPlanFaces } from './face-views.ts';
import { jobIdOf } from './job-id.ts';
import { readPlanAudio } from './scene-audio.ts';
import { sentencesForPage } from './page-sentences.ts';
import { NOT_CHECKED, sceneCheckView } from './scene-check.ts';
import { sourceReader } from './scene-sources.ts';
import type { SceneCheckView, SceneView, ScriptView, VoiceSetupView } from './script-types.ts';
import { slideReader } from './slide-view.ts';
import { canRecord, readPlanTakes } from './take-views.ts';

export type VoiceSetup = Pick<VoiceSetupView, 'hasKey' | 'freeDrivers'>;

export type ViewResult = { view: ScriptView } | { problems: string[] };

// Why the page cannot edit this plan. The numbers are those `render` and `check` allow.
function problemsWithPlan(plan: VideoPlan, deck: Deck): string[] {
  if (plan.scenes.length > MAX_SCENES) {
    return [`The plan has ${plan.scenes.length} scenes; the editor shows at most ${MAX_SCENES}.`];
  }
  const tooLong = plan.scenes.filter((scene) => scene.narration.text.length > MAX_NARRATION_CHARACTERS);
  return [
    ...checkPlanFitsDeck(plan, deck).map((issue) => issue.message),
    ...tooLong.map((scene) => `The narration of scene ${quoted(scene.id)} is longer than ${MAX_NARRATION_CHARACTERS} characters, more than the editor can show.`),
  ];
}

interface CheckViews {
  lines: string[] | null;
  viewOf(sceneId: string): SceneCheckView;
}

// The plan says only whether it was checked. What the check found is worked out again from the
// words as they are now, so a plan changed by hand can never show an old result.
async function readCheck(plan: VideoPlan, deck: Deck): Promise<CheckViews> {
  if (plan.fact_check === null) {
    return { lines: null, viewOf: () => NOT_CHECKED };
  }
  const checked = await checkWithDeck(plan, deck);
  if ('issue' in checked) {
    return { lines: [checked.issue.message], viewOf: () => NOT_CHECKED };
  }
  const { scenes, report, summary } = checked;
  const differing = new Set(summary.elements_differing);
  const views = new Map(
    scenes.map((sceneCheck, index) => {
      const evidenceDiffers = plan.scenes[index]?.element_ids.some((id) => differing.has(id)) ?? false;
      return [sceneCheck.sceneId, sceneCheckView(sceneCheck, report, evidenceDiffers)];
    }),
  );
  const lines = resultLines(scenes, summary).filter((line) => line !== '');
  return { lines, viewOf: (sceneId) => views.get(sceneId) ?? NOT_CHECKED };
}

function lengthOf(scene: Scene, clip: SceneClip | undefined): SceneView['length'] {
  const timing = sceneTiming(scene, clip);
  if (timing === null) {
    return null;
  }
  return { seconds: timing.frameCount / RENDER_FPS, from: timing.source === 'measured_audio' ? 'audio' : 'plan' };
}

function voiceSetupView(setup: VoiceSetup, entries: VoiceEntry[]): VoiceSetupView {
  const paid = entries.find((entry) => entry.driver === 'elevenlabs');
  const models = Object.entries(SPEECH_PRICES.models).map(([id, { usdPer1000Characters }]) => ({ id, usdPer1000Characters }));
  const isKnownModel = models.some((model) => model.id === paid?.model);
  return { ...setup, voice: paid?.voice ?? '', model: isKnownModel ? (paid?.model ?? '') : DEFAULT_SPEECH_MODEL, models };
}

export async function readScriptView(folder: string, files: JobFileList, setup: VoiceSetup): Promise<ViewResult> {
  const deckRead = await readDeckFile(folder);
  if (!deckRead.ok) {
    return { problems: [deckRead.issue.message] };
  }
  const planRead = await readPlanFile(folder);
  if (!planRead.ok) {
    return { problems: [planRead.issue.message] };
  }
  const deck = deckRead.value;
  const plan = planRead.value;
  const problems = problemsWithPlan(plan, deck);
  if (problems.length > 0) {
    return { problems };
  }

  const units = new Map(deck.units.map((unit) => [unit.id, unit]));
  const pictures = await measurePictures(folder, deck, plan);
  const slideOf = slideReader({ deck, pictureSizes: pictures.sizes, files });
  const sourcesOf = sourceReader(deck);
  const planTakes = await readPlanTakes(folder, files);
  const planAudio = await readPlanAudio(folder, plan, files, planTakes.isOfOtherWords);
  const faces = await readPlanFaces(folder, plan);
  const check = await readCheck(plan, deck);

  const forPage = sentencesForPage(plan.scenes.map((scene) => scene.id));
  const scenes: SceneView[] = [];
  for (const scene of plan.scenes) {
    const unit = units.get(scene.source_unit_id);
    const audio = await planAudio.audioOf(scene);
    const entry = planAudio.entries.find((one) => one.scene_id === scene.id);
    scenes.push({
      id: scene.id,
      shownId: printableSentence(scene.id),
      slide: slideOf(scene, unit),
      slideText: printableSentence((unit?.text_context ?? '').replace(/\s+/g, ' ').trim()),
      narration: scene.narration.text,
      wordsSha256: narrationSha256(scene.narration.text),
      canEdit: !scene.id.includes('/'),
      length: lengthOf(scene, audio.clip),
      plannedSeconds: lengthOf(scene, undefined)?.seconds ?? null,
      sources: await sourcesOf(scene),
      audio: { ...audio.view, message: forPage(audio.view.message) },
      usesRecording: entry?.driver === 'files',
      takes: await planTakes.takesOf(scene, entry, audio.clip !== undefined),
      canRecord: canRecord(scene, plan),
      face: faces.faceOf(scene, entry),
      check: check.viewOf(scene.id),
    });
  }
  const view: ScriptView = {
    folderName: printableSentence(basename(folder)),
    jobId: jobIdOf(folder),
    revision: plan.revision,
    fingerprint: planFingerprint(plan),
    totalSeconds: scenes.reduce((sum, scene) => sum + (scene.length?.seconds ?? 0), 0),
    wordsPerSecond: WORDS_PER_SECOND,
    scenes,
    checkLines: check.lines?.map(forPage) ?? null,
    voiceFileProblem: planAudio.problem === null ? null : forPage(planAudio.problem),
    takesProblem: planTakes.problem,
    presenter: { ...faces.presenter, problem: faces.presenter.problem === null ? null : forPage(faces.presenter.problem) },
    voice: voiceSetupView(setup, planAudio.entries),
  };
  return { view };
}
