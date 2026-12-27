// The fact check of one scene in words. The check itself is the `check` command's; this file only
// says what it found, and never makes "nothing was compared" look like a good result.
import type { FactQuestion, NarrationFactCheck } from '../../packages/contracts/src/fact-check.ts';
import { LONG_TEXT, quoted } from '../../packages/contracts/src/printable-text.ts';
import { canBeAnswered } from '../cli/src/check-summary.ts';
import type { SceneCheck } from '../cli/src/check-summary.ts';
import type { SceneCheckView } from './script-types.ts';

const MAX_ITEMS_SHOWN = 20;

export const NOT_CHECKED: SceneCheckView = {
  result: 'not_checked',
  headline: 'Not checked',
  lines: ['The saved words of this plan have not been checked since they last changed.'],
};

function plural(count: number, noun: string): string {
  return `${count} ${noun}${count === 1 ? '' : 's'}`;
}

function limited(lines: string[]): string[] {
  const hiddenCount = lines.length - MAX_ITEMS_SHOWN;
  return hiddenCount > 0 ? [...lines.slice(0, MAX_ITEMS_SHOWN), `and ${hiddenCount} more`] : lines;
}

function whyNotCompared(scene: SceneCheck): string {
  if (scene.citesEvidence) {
    return 'Nothing here was compared: the sentences of a scene that cites evidence are not audited, and the scene shows no table or chart to ask about.';
  }
  return 'Nothing here was compared: there is no sentence of three words or more, and no table or chart to ask about.';
}

function headlineFor(unsupportedCount: number, unstatedCount: number): string {
  const parts = [
    ...(unsupportedCount > 0 ? [`${plural(unsupportedCount, 'sentence')} not supported by the evidence`] : []),
    ...(unstatedCount > 0 ? [`${plural(unstatedCount, 'fact')} not stated`] : []),
  ];
  return parts.length > 0 ? parts.join(', ') : 'No problem found by word matching';
}

// `evidenceDiffers`: the plan's copy of what this scene features is not what deck.json holds, so
// whatever the comparison says was said about the wrong evidence.
export function sceneCheckView(scene: SceneCheck, report: NarrationFactCheck, evidenceDiffers: boolean): SceneCheckView {
  if (evidenceDiffers) {
    const line = 'The evidence in plan.json is not what deck.json holds for this scene, so its words were not compared with the deck. Run the plan step again.';
    return { result: 'problem', headline: 'The evidence differs from the deck', lines: [line] };
  }
  if (!scene.isCompared) {
    return { result: 'not_compared', headline: 'Not compared', lines: [whyNotCompared(scene), 'A wrong number here is not found.'] };
  }
  const claims = report.unsupported_claims.filter((claim) => claim.scene_id === scene.sceneId);
  const answerable = scene.questions.filter(canBeAnswered);
  const unstated = answerable.filter((question) => !question.correct);
  const sentenceLine = scene.citesEvidence
    ? 'The sentences were not compared, because the scene cites evidence. A wrong number shows only if it leaves a fact unstated.'
    : `${plural(scene.sentencesAudited, 'sentence')} compared with the evidence, word by word.`;
  const factLine = `Facts of the tables and charts that the words state: ${answerable.length - unstated.length} of ${answerable.length}.`;
  return {
    result: claims.length + unstated.length > 0 ? 'problem' : 'nothing_found',
    headline: headlineFor(claims.length, unstated.length),
    lines: [
      sentenceLine,
      ...(answerable.length > 0 ? [factLine] : []),
      ...limited(claims.map((claim) => `Not supported: ${quoted(claim.claim, LONG_TEXT)}`)),
      ...limited(unstated.map(unstatedLine)),
    ],
  };
}

function unstatedLine({ question, expected }: FactQuestion): string {
  return `Not stated: ${quoted(question, LONG_TEXT)} expects ${quoted(expected, LONG_TEXT)}`;
}
