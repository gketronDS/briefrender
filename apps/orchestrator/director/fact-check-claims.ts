// Finds narration sentences that no evidence supports: the reference's `_claim_audit`.
//
// Only a scene whose narration cites no known evidence is audited. As soon as one of its
// `evidence_refs` exists in the plan, the reference trusts the whole narration.
import type { EvidenceSpan } from '../../../packages/contracts/src/deck.ts';
import type { UnsupportedClaim } from '../../../packages/contracts/src/fact-check.ts';
import type { Scene, VideoPlan } from '../../../packages/contracts/src/video-plan.ts';
import { comparableText, countSharedWords, isNearVerbatim } from './fact-check-text.ts';
import type { ComparableText } from './fact-check-text.ts';
import { pythonSplitWhitespace, pythonStrip, splitSentences } from './python-text.ts';

// A sentence with fewer words than this is not a claim.
export const MIN_CLAIM_WORDS = 3;

const UNSUPPORTED_REASON = 'no evidence_refs and no near-verbatim match to any evidence span';

export interface SceneClaims {
  sceneId: string;
  // True when the narration cites evidence that exists; then it has no claims to audit.
  citesEvidence: boolean;
  claims: string[];
}

// All the evidence in the plan by id. When an id is used twice, the later one is kept.
export function evidenceById(plan: VideoPlan): Map<string, EvidenceSpan> {
  const spans = new Map<string, EvidenceSpan>();
  for (const element of Object.values(plan.elements)) {
    for (const span of element.evidence) {
      spans.set(span.id, span);
    }
  }
  return spans;
}

export function claimsToAudit(scene: Scene, evidence: ReadonlyMap<string, EvidenceSpan>): SceneClaims {
  const citesEvidence = scene.narration.evidence_refs.some((ref) => evidence.has(ref));
  if (citesEvidence) {
    return { sceneId: scene.id, citesEvidence, claims: [] };
  }
  const sentences = splitSentences(scene.narration.text).map((sentence) => pythonStrip(sentence));
  const claims = sentences.filter((sentence) => pythonSplitWhitespace(sentence).length >= MIN_CLAIM_WORDS);
  return { sceneId: scene.id, citesEvidence, claims };
}

// A claim is compared with every piece of evidence in the plan, not only its own scene's.
export function findUnsupportedClaims(scenes: SceneClaims[], evidence: ReadonlyMap<string, EvidenceSpan>): UnsupportedClaim[] {
  const comparableEvidence = differentTexts(evidence);
  const unsupported: UnsupportedClaim[] = [];
  for (const { sceneId, claims } of scenes) {
    for (const claim of claims) {
      const comparableClaim = comparableText(claim);
      const isSupported = comparableEvidence.some((text) => isNearVerbatim(comparableClaim, text));
      if (!isSupported) {
        unsupported.push({ scene_id: sceneId, claim, reason: UNSUPPORTED_REASON });
      }
    }
  }
  return unsupported;
}

// Table cells often repeat, and one copy of a text decides as well as many.
function differentTexts(evidence: ReadonlyMap<string, EvidenceSpan>): ComparableText[] {
  const texts = new Map<string, ComparableText>();
  for (const span of evidence.values()) {
    const text = comparableText(span.text);
    texts.set(text.normalized, text);
  }
  return [...texts.values()];
}

export interface ClosestEvidence {
  span: EvidenceSpan;
  sharedWords: number;
}

export interface EvidenceSearch {
  // How many different words the claim has.
  claimWords: number;
  // The evidence that shares the most words with the claim, best first; none that shares none.
  closest: ClosestEvidence[];
}

// Shows a reader what an unsupported claim was compared with. It changes no result.
export function closestEvidence(claim: string, evidence: ReadonlyMap<string, EvidenceSpan>, limit: number): EvidenceSearch {
  const comparableClaim = comparableText(claim);
  const candidates: ClosestEvidence[] = [];
  for (const span of evidence.values()) {
    const sharedWords = countSharedWords(comparableClaim, comparableText(span.text));
    if (sharedWords > 0) {
      candidates.push({ span, sharedWords });
    }
  }
  // The sort is stable, so evidence that shares as many words stays in plan order.
  candidates.sort((first, second) => second.sharedWords - first.sharedWords);
  return { claimWords: comparableClaim.words.size, closest: candidates.slice(0, limit) };
}
