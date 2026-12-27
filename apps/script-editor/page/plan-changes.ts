// Says what is other in a plan that something else changed while the page was open.
import type { ScriptView } from '../script-types.ts';

interface PlanWords {
  fingerprint: string;
  scenes: Pick<ScriptView['scenes'][number], 'id' | 'narration'>[];
}

export function changesInPlan(before: PlanWords, now: PlanWords): string[] {
  if (before.fingerprint === now.fingerprint) {
    return [];
  }
  const earlierWords = new Map(before.scenes.map((scene) => [scene.id, scene.narration]));
  const idsNow = now.scenes.map((scene) => scene.id);
  const changes: string[] = [];
  before.scenes.forEach((scene, index) => {
    if (!idsNow.includes(scene.id)) {
      changes.push(`The earlier scene ${index + 1} is gone.`);
    }
  });
  now.scenes.forEach((scene, index) => {
    const earlier = earlierWords.get(scene.id);
    if (earlier === undefined) {
      changes.push(`Scene ${index + 1} is new.`);
    } else if (earlier !== scene.narration) {
      changes.push(`Scene ${index + 1} has other words now.`);
    }
  });
  // Only the scenes that both plans have can have changed places.
  const orderBefore = before.scenes.map((scene) => scene.id).filter((id) => idsNow.includes(id));
  const orderNow = idsNow.filter((id) => earlierWords.has(id));
  if (orderBefore.some((id, index) => id !== orderNow[index])) {
    changes.push('The scenes are in another order now.');
  }
  return changes.length === 0 ? ['The scenes and their words are the same.'] : changes;
}
