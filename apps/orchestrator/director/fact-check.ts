// The fact check: does the narration agree with the evidence in the plan? This is the
// reference's `check_plan` with no gateway, so no model is asked and the result is always
// the same for the same plan. It asks two things:
//
// 1. Does the narration state the facts of the elements it features (table cells, chart
//    axes, labelled numbers)? Each fact is a question; at least 70% must be answered.
// 2. Does a narration that cites no evidence make claims that no evidence supports?
//
// docs/fact-check.md says in plain words what this can and cannot find.
import type { FactQuestion, NarrationFactCheck } from '../../../packages/contracts/src/fact-check.ts';
import type { VideoPlan } from '../../../packages/contracts/src/video-plan.ts';
import { claimsToAudit, evidenceById, findUnsupportedClaims } from './fact-check-claims.ts';
import { questionsFromEvidence } from './fact-check-questions.ts';
import type { EvidenceQuestion } from './fact-check-questions.ts';
import { narrationStates, searchableNarration } from './fact-check-text.ts';
import type { SearchableNarration } from './fact-check-text.ts';

export const ANSWERED_RATE_TO_PASS = 0.7;

export function checkPlan(plan: VideoPlan): NarrationFactCheck {
  const questions = answerQuestions(questionsFromEvidence(plan), plan);

  const evidence = evidenceById(plan);
  const sceneClaims = plan.scenes.map((scene) => claimsToAudit(scene, evidence));
  const unsupportedClaims = findUnsupportedClaims(sceneClaims, evidence);

  const passed = unsupportedClaims.length === 0 && answeredRate(questions) >= ANSWERED_RATE_TO_PASS;
  return { passed, unsupported_claims: unsupportedClaims, questions };
}

function answerQuestions(questions: EvidenceQuestion[], plan: VideoPlan): FactQuestion[] {
  // When two scenes share an id, the later one's narration is searched, as in the reference.
  const narrationTexts = new Map(plan.scenes.map((scene) => [scene.id, scene.narration.text]));
  const searchableByScene = new Map<string, SearchableNarration>();

  return questions.map(({ question, expected, spanId, sceneId }) => {
    let narration = searchableByScene.get(sceneId);
    if (narration === undefined) {
      narration = searchableNarration(narrationTexts.get(sceneId) ?? '');
      searchableByScene.set(sceneId, narration);
    }
    const correct = narrationStates(expected, narration);
    const answered = correct ? expected : '';
    return { question, expected, answered, correct, span_id: spanId, scene_id: sceneId };
  });
}

// The share of the questions the narration answers; 1 when there is nothing to ask.
function answeredRate(questions: FactQuestion[]): number {
  if (questions.length === 0) {
    return 1;
  }
  const answeredCount = questions.filter((question) => question.correct).length;
  return answeredCount / questions.length;
}
