// Which scenes a changed detail reaches, and whether their words can still be true.
//
// A scene is reached when its slide shows something that changed, or when it cites it. Its words
// are at risk when they cite the changed thing, repeat its old wording, or cite nothing at all,
// because then nobody can tell what they rest on. A scene that is not reached is never changed.
import type { Fact } from '../../../packages/contracts/src/brief.ts';
import type { Deck, VisualElement } from '../../../packages/contracts/src/deck.ts';
import type { Scene, VideoPlan } from '../../../packages/contracts/src/video-plan.ts';
import { CODE_IS_NOT_BEHAVIOUR } from '../../media-executor/src/brief-deck/make-deck.ts';
import { findDeckElement } from '../director/deck-evidence.ts';
import { sourceResult } from './fact-changes.ts';
import { isTelling, mentions, numbersGone } from './old-wording.ts';
import { changedWords, swapWords } from './swap-words.ts';
import type { WordSwap } from './swap-words.ts';
import type { TouchedElement } from './touched-elements.ts';
import { partName, shownText } from './update-deck.ts';

export interface AffectedScene {
  sceneId: string;
  // False: only what the scene shows changes, and the words stay. A person should still read
  // them: "five times faster" can be false without naming a number.
  wordsAtRisk: boolean;
  // The narration with the changed words swapped; null when a person has to write it.
  proposedText: string | null;
}

export function findAffectedScenes(plan: VideoPlan, deck: Deck, touched: TouchedElement[]): AffectedScene[] {
  return plan.scenes.flatMap((scene) => {
    const unit = deck.units.find((candidate) => candidate.id === scene.source_unit_id);
    const shownIds = new Set([...(unit?.element_ids ?? []), ...scene.element_ids]);
    const touchedHere = touched.filter(({ elementId }) => shownIds.has(elementId) || citesElement(scene, elementId));
    return touchedHere.length === 0 ? [] : [assessScene(scene, touchedHere)];
  });
}

function assessScene(scene: Scene, touchedHere: TouchedElement[]): AffectedScene {
  const narration = scene.narration.text;
  if (narration.trim() === '') {
    return { sceneId: scene.id, wordsAtRisk: false, proposedText: null };
  }
  const citesNothing = scene.narration.evidence_refs.length === 0;
  const atRisk = touchedHere.filter((element) => citesNothing || citesElement(scene, element.elementId) || repeatsOldWording(narration, element));
  if (atRisk.length === 0) {
    return { sceneId: scene.id, wordsAtRisk: false, proposedText: null };
  }
  const swaps: WordSwap[] = [];
  for (const element of atRisk) {
    if (element.swaps === null) {
      return { sceneId: scene.id, wordsAtRisk: true, proposedText: null };
    }
    swaps.push(...element.swaps);
  }
  const proposedText = swapWords(narration, swaps);
  // An old number left in another sentence would make the proposal half true.
  const oldWordingStays = proposedText !== null && atRisk.some((element) => repeatsOldWording(proposedText, element));
  return { sceneId: scene.id, wordsAtRisk: true, proposedText: oldWordingStays ? null : proposedText };
}

// An evidence id starts with the id of its element: `el_5_2:text:0`.
export function citesElement(scene: Scene, elementId: string): boolean {
  return scene.narration.evidence_refs.some((ref) => ref.startsWith(`${elementId}:`));
}

function repeatsOldWording(narration: string, element: TouchedElement): boolean {
  return element.oldWording.some((words) => mentions(words, narration));
}

// ── Old wording that stays ───────────────────────────────────────────────────

// Places that may be out of date and that the update does not correct. A person decides about
// them, so they are only listed: `name` says where, `text` what stands there.
export interface PossiblyStale {
  name: string;
  text: string;
  reason: string;
}

export interface StaleInput {
  // The plan as it will be, or as it is while some scenes still wait for their words.
  plan: VideoPlan;
  deck: Deck;
  touched: TouchedElement[];
  factsBefore: Fact[];
  factsAfter: Fact[];
  // Scenes whose words in `plan` are not the ones they will have, so they are not searched.
  rewrittenIds: ReadonlySet<string>;
}

// Every slide and every narration is searched, also the ones this update writes.
export function findPossiblyStale({ plan, deck, touched, factsBefore, factsAfter, rewrittenIds }: StaleInput): PossiblyStale[] {
  const oldWording = [...new Set([...oldFactWording(factsBefore, factsAfter), ...touched.flatMap((element) => element.oldWording)])];
  const touchedById = new Map(touched.map((element) => [element.elementId, element]));
  const found: PossiblyStale[] = [];
  const search = (name: string, text: string, touch?: TouchedElement, valuesNow: string[] = []) => {
    const words = oldWording.find((candidate) => !valuesNow.includes(candidate) && mentions(candidate, text));
    if (words !== undefined) {
      found.push({ name, text, reason: `it still says "${words}"` });
    } else if (touch?.slideChanged === false) {
      const what = touch.citations === null ? 'a fact behind it changed' : 'it has other facts behind it now';
      found.push({ name, text, reason: `${what}, but its words did not change` });
    }
  };

  for (const scene of plan.scenes.filter((candidate) => !rewrittenIds.has(candidate.id))) {
    search(`The narration of ${scene.id}`, scene.narration.text);
  }
  for (const unit of deck.units) {
    for (const element of unit.element_ids.flatMap((id) => findDeckElement(deck, id) ?? [])) {
      search(`Slide ${unit.index}, ${partName(deck, unit, element)}`, shownText(element), touchedById.get(element.id), valuesBehind(element, factsAfter));
    }
    // The program's own note never goes out of date, and no brief can change it.
    if (unit.speaker_notes !== CODE_IS_NOT_BEHAVIOUR) {
      search(`Slide ${unit.index}, speaker notes`, unit.speaker_notes);
    }
  }
  search('The outline in plan.json', plan.outline);
  return found;
}

// Another fact's old value can be this slide's new one, as when two numbers change places.
function valuesBehind(element: VisualElement, facts: Fact[]): string[] {
  return facts.filter((fact) => element.fact_ids?.includes(fact.id) === true).map((fact) => String(fact.value));
}

// What the facts said before, also facts that no slide cites. An old value always counts, even
// when another fact or an "up from 318" still says it: only a person can tell which is meant.
function oldFactWording(factsBefore: Fact[], factsAfter: Fact[]): string[] {
  const valuesNow = factsAfter.map((fact) => fact.value);
  return factsBefore.flatMap((before) => {
    const after = factsAfter.find((fact) => fact.id === before.id);
    if (after === undefined) {
      const isElsewhere = before.value === undefined || valuesNow.includes(before.value);
      return isElsewhere ? [] : [String(before.value)];
    }
    const oldValue = before.value === undefined || before.value === after.value ? [] : [String(before.value)];
    const [resultBefore, resultAfter] = [sourceResult(before.source) ?? '', sourceResult(after.source) ?? ''];
    const numbers = [...numbersGone(before.statement, after.statement), ...numbersGone(resultBefore, resultAfter)];
    const swaps = [changedWords(before.statement, after.statement), changedWords(resultBefore, resultAfter)];
    const words = swaps.flatMap((swap) => (swap !== null && isTelling(swap.before) ? [swap.before] : []));
    return [...oldValue, ...numbers, ...words];
  });
}
