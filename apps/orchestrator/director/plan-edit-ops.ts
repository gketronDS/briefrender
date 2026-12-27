// Reads the ops of an edit:
// `{ base_revision, base_fingerprint, ops: [{ op: "replace", path, value }] }`.
// The rules are the Python reference's (aacc dev@6b93724, `apply_ops` and `update_plan`): only
// `replace`, only the paths listed below, and scenes named by id, never by position. A path is
// split at every '/' and compared as it is: there are no '~0' or '~1' escapes and no '..'.
//
// `/scenes/<id>/element_ids` and `base_fingerprint` are extensions: the reference refuses the
// first and does not know the second.
import { z } from 'zod';
import { CameraMoveSchema } from '../../../packages/contracts/src/video-plan.ts';
import type { CameraMove } from '../../../packages/contracts/src/video-plan.ts';
import * as issues from './plan-edit-issues.ts';
import type { PlanEditIssue } from './plan-edit-issues.ts';

// The new values for one scene. A key that is absent leaves that field as it is.
export interface SceneEdits {
  narrationText?: string;
  evidenceRefs?: string[];
  elementIds?: string[];
  duration?: number;
  focusOrder?: CameraMove[];
}

export interface PlanEdits {
  outline?: string;
  voiceId?: string | null;
  scenes: Map<string, SceneEdits>;
  // Every path the ops replace, once each, in the order they first appear.
  changedPaths: string[];
}

export type ReadResult<T> = { ok: true; value: T } | { ok: false; issues: PlanEditIssue[] };

const EditsSchema = z.looseObject({
  base_revision: z.number().int(),
  // Optional only here, so that leaving it out gets a sentence of its own; see plan-edits.ts.
  base_fingerprint: z.string().optional(),
  ops: z.array(z.unknown()),
});

export interface EditsEnvelope {
  baseRevision: number;
  baseFingerprint: string | undefined;
  ops: unknown[];
}

// The outer shape only: the list is counted before any op is looked at.
export function readEditsEnvelope(edits: unknown): ReadResult<EditsEnvelope> {
  const parsed = EditsSchema.safeParse(edits);
  if (!parsed.success) {
    return { ok: false, issues: [issues.editsInvalid()] };
  }
  const { base_revision: baseRevision, base_fingerprint: baseFingerprint, ops } = parsed.data;
  if (ops.length === 0) {
    return { ok: false, issues: [issues.noOps()] };
  }
  if (ops.length > issues.MAX_EDIT_OPS) {
    return { ok: false, issues: [issues.tooManyOps(ops.length)] };
  }
  return { ok: true, value: { baseRevision, baseFingerprint, ops } };
}

const TextValue = z.string();
const VoiceValue = z.string().nullable();
const IdListValue = z.array(z.string()).max(issues.MAX_LIST_ENTRIES);
// z.number() refuses Infinity, which JSON.parse gives for a number such as 1e999.
const DurationValue = z.number();
const MovesValue = z.array(CameraMoveSchema).max(issues.MAX_LIST_ENTRIES);

const ID_LIST_EXPECTED = `a list of at most ${issues.MAX_LIST_ENTRIES} ids`;
const MOVES_EXPECTED =
  `a list of at most ${issues.MAX_LIST_ENTRIES} camera moves, each with kind, start and duration, and an optional element_id and bbox (x, y, w, h)`;

// What follows `/scenes/<id>/` in an editable path, with what its value must be. `store` puts
// a value of the right shape into the scene's edits and returns false for any other value.
interface SceneField {
  expected: string;
  store: (edits: SceneEdits, value: unknown) => boolean;
}

// A Map, so a path such as `/scenes/scn_01/constructor` finds nothing.
const SCENE_FIELDS: ReadonlyMap<string, SceneField> = new Map([
  ['narration/text', { expected: 'text', store: (edits, value) => storeParsed(TextValue, value, (text) => (edits.narrationText = text)) }],
  ['narration/evidence_refs', { expected: ID_LIST_EXPECTED, store: (edits, value) => storeParsed(IdListValue, value, (ids) => (edits.evidenceRefs = ids)) }],
  ['element_ids', { expected: ID_LIST_EXPECTED, store: (edits, value) => storeParsed(IdListValue, value, (ids) => (edits.elementIds = ids)) }],
  ['duration', { expected: 'a number of seconds', store: (edits, value) => storeParsed(DurationValue, value, (seconds) => (edits.duration = seconds)) }],
  ['focus_order', { expected: MOVES_EXPECTED, store: (edits, value) => storeParsed(MovesValue, value, (moves) => (edits.focusOrder = moves)) }],
]);

function storeParsed<T>(schema: z.ZodType<T>, value: unknown, assign: (parsed: T) => void): boolean {
  const parsed = schema.safeParse(value);
  if (!parsed.success) {
    return false;
  }
  assign(parsed.data);
  return true;
}

type EditTarget = { kind: 'outline' } | { kind: 'voice_id' } | { kind: 'scene'; sceneId: string; field: SceneField };

// Null for any path that is not editable.
function readTarget(path: string): EditTarget | null {
  const [beforeFirstSlash, topField, sceneId, ...fieldSegments] = path.split('/');
  if (beforeFirstSlash !== '') {
    return null;
  }
  if (sceneId === undefined) {
    return topField === 'outline' || topField === 'voice_id' ? { kind: topField } : null;
  }
  const field = SCENE_FIELDS.get(fieldSegments.join('/'));
  if (topField !== 'scenes' || field === undefined) {
    return null;
  }
  return { kind: 'scene', sceneId, field };
}

interface ReplaceOp {
  opNumber: number;
  path: string;
  target: EditTarget;
  value: unknown;
}

function readOp(op: unknown, opNumber: number, sceneIds: ReadonlySet<string>): ReplaceOp | PlanEditIssue {
  if (typeof op !== 'object' || op === null || Array.isArray(op)) {
    return issues.opInvalid(opNumber, 'is not an object');
  }
  if (!('op' in op) || op.op !== 'replace') {
    return issues.opInvalid(opNumber, 'must have "op": "replace"; no other operation is supported');
  }
  if (!('path' in op) || typeof op.path !== 'string') {
    return issues.opInvalid(opNumber, 'must have a "path" that is text');
  }
  if (!('value' in op)) {
    return issues.opInvalid(opNumber, 'must have a "value"');
  }
  const target = readTarget(op.path);
  if (target === null) {
    return issues.pathNotEditable(opNumber, op.path);
  }
  if (target.kind === 'scene' && !sceneIds.has(target.sceneId)) {
    return issues.unknownScene(opNumber, target.sceneId);
  }
  return { opNumber, path: op.path, target, value: op.value };
}

// Puts one op's value into `edits`, or returns the issue with its value.
function storeOp(edits: PlanEdits, { opNumber, path, target, value }: ReplaceOp): PlanEditIssue | null {
  if (target.kind === 'outline') {
    const isStored = storeParsed(TextValue, value, (text) => (edits.outline = text));
    return isStored ? null : issues.valueInvalid(opNumber, path, null, 'text');
  }
  if (target.kind === 'voice_id') {
    const isStored = storeParsed(VoiceValue, value, (voiceId) => (edits.voiceId = voiceId));
    return isStored ? null : issues.valueInvalid(opNumber, path, null, 'text or null');
  }
  const sceneEdits = edits.scenes.get(target.sceneId) ?? {};
  edits.scenes.set(target.sceneId, sceneEdits);
  const isStored = target.field.store(sceneEdits, value);
  return isStored ? null : issues.valueInvalid(opNumber, path, target.sceneId, target.field.expected);
}

// Reads every op, collecting every problem. As in the reference, when a path appears more than
// once the last value wins, and only that last value has to have the right shape.
export function readOps(ops: unknown[], sceneIds: ReadonlySet<string>): ReadResult<PlanEdits> {
  const found: PlanEditIssue[] = [];
  const lastOpByPath = new Map<string, ReplaceOp>();
  for (const [index, op] of ops.entries()) {
    const read = readOp(op, index + 1, sceneIds);
    if ('code' in read) {
      found.push(read);
    } else {
      lastOpByPath.set(read.path, read);
    }
  }

  const edits: PlanEdits = { scenes: new Map(), changedPaths: [...lastOpByPath.keys()] };
  for (const op of lastOpByPath.values()) {
    const issue = storeOp(edits, op);
    if (issue !== null) {
      found.push(issue);
    }
  }
  return found.length > 0 ? { ok: false, issues: found } : { ok: true, value: edits };
}
