// The Director thread: a small LangGraph that freezes a creator-written goal with the kept
// evidence, waits for a decision, then waits for the creator, whose reply freezes the next
// revision of the same thread. The graph only sequences waits.
// Approval, batch receipts, evidence selection and result validation stay in the server code
// outside it.
import { Annotation, Command, MemorySaver, START, StateGraph, interrupt } from '@langchain/langgraph';
import { z } from 'zod';
import type { Observation } from './contracts.ts';
import { prepareDemonstrationDecision } from './decision.ts';
import type { DemonstrationDecisionRequest } from './decision.ts';
import type { DemonstrationResult } from './demonstration-result.ts';
import { decisionModel } from './message-batch.ts';

export const creatorGoalSchema = z.string().trim().min(1).max(500);
export const creatorReplySchema = z.string().trim().min(1).max(300);

// Declared configuration, not a provider report (FAC-65 C09): this is the runtime the scene
// is set up to ask. The model a reply actually reports is recorded with the collected decision.
export const selectedRuntime = {
  binding: 'direct_api',
  adapter: 'anthropic_message_batches',
  requestedModel: decisionModel,
  outputMode: 'native_schema',
  decisionKinds: ['demonstration_design'],
  source: 'declared_configuration',
} as const;

export const threadLimits = { maxRevisions: 5, paidRequests: 'one creator approval per request' } as const;

export interface DecisionDelivery {
  requestId: string; // the stored request this outcome was validated against
  summary: string; // e.g. 'Validated: proposal' or 'Rejected: …'
  result?: DemonstrationResult; // present only when validation passed
}

export interface DirectorRevision {
  number: number;
  request: DemonstrationDecisionRequest;
  reply: string | null;
  outcome: DecisionDelivery | null;
}

export type DirectorWait =
  | { kind: 'decision'; revision: number; requestId: string }
  | { kind: 'creator'; revision: number; question: string };

export interface DirectorThreadView {
  threadId: string;
  goal: string;
  replies: string[];
  runtime: typeof selectedRuntime;
  limits: typeof threadLimits;
  revisions: DirectorRevision[];
  waitingFor: DirectorWait | null;
}

export type StepRefusal = 'invalid_input' | 'missing_evidence' | 'out_of_turn' | 'revision_limit';

export type StepOutcome =
  | { ok: true; view: DirectorThreadView }
  | { ok: false; code: StepRefusal; reason: string };

export interface Director {
  start(goal: string, evidence: Observation[]): Promise<StepOutcome>;
  read(): Promise<DirectorThreadView | null>;
  deliverDecision(delivery: DecisionDelivery): Promise<StepOutcome>;
  reply(text: string, evidence: Observation[]): Promise<StepOutcome>;
}

// What reply() resumes await_creator with: already validated text and a cloned evidence snapshot.
interface CreatorReply {
  text: string;
  evidence: Observation[];
}

// Every field is last-write-wins: a node returns the whole new value for what it changes.
const DirectorState = Annotation.Root({
  goal: Annotation<string>(),
  replies: Annotation<string[]>(),
  evidence: Annotation<Observation[]>(),
  revisions: Annotation<DirectorRevision[]>(),
});

type DirectorStateValues = typeof DirectorState.State;

function freezeRevision(state: DirectorStateValues): Partial<DirectorStateValues> {
  const request = prepareDemonstrationDecision(state.evidence, state.goal, state.replies);
  if (request === null) {
    // start() and reply() refuse empty evidence before the graph runs, so this is a programming error.
    throw new Error('freeze_revision needs at least one kept attempt.');
  }
  const revision: DirectorRevision = {
    number: state.revisions.length + 1,
    request,
    reply: state.replies.at(-1) ?? null,
    outcome: null,
  };
  return { revisions: [...state.revisions, revision] };
}

function latestRevision(state: DirectorStateValues): DirectorRevision {
  return state.revisions[state.revisions.length - 1];
}

function awaitDecision(state: DirectorStateValues): Partial<DirectorStateValues> {
  // LangGraph re-runs a resumed node from its first line, so nothing changes state before
  // the interrupt. On resume, interrupt() returns the delivery that deliverDecision checked.
  const latest = latestRevision(state);
  const wait: DirectorWait = { kind: 'decision', revision: latest.number, requestId: latest.request.id };
  const delivered = interrupt(wait) as DecisionDelivery;
  const decided: DirectorRevision = { ...latest, outcome: delivered };
  const earlier = state.revisions.slice(0, -1);
  return { revisions: [...earlier, decided] };
}

// The question the creator sees depends only on the validated outcome of the latest revision.
function scopedQuestionFor(outcome: DecisionDelivery | null): string {
  const result = outcome?.result;
  if (result === undefined) return 'No validated decision arrived. Reply to prepare another request.';
  switch (result.kind) {
    case 'needs_input': return result.question;
    case 'proposal': return 'Reply to change this demonstration, or keep it as the recommendation for capture.';
    case 'needs_evidence': return 'The Director needs more evidence. Keep the missing attempts, then reply to continue.';
    case 'unsupported': return 'The Director cannot support this goal from the observed evidence. Reply to narrow it.';
  }
}

function awaitCreator(state: DirectorStateValues): Partial<DirectorStateValues> {
  // As in awaitDecision, nothing changes state before the interrupt. On resume, interrupt()
  // returns the reply that reply() validated, and the evidence snapshot it cloned.
  const latest = latestRevision(state);
  const wait: DirectorWait = { kind: 'creator', revision: latest.number, question: scopedQuestionFor(latest.outcome) };
  const reply = interrupt(wait) as CreatorReply;
  // The reply replaces the evidence snapshot: the next revision freezes what the creator
  // kept when replying. Earlier revisions keep the requests they already froze.
  return { replies: [...state.replies, reply.text], evidence: reply.evidence };
}

function buildDirectorGraph() {
  // MemorySaver keeps thread state in this process: it lives as long as the scene's selection
  // and prepared request do, and is gone after a server restart. Durable waits belong to FAC-70.
  return new StateGraph(DirectorState)
    .addNode('freeze_revision', freezeRevision)
    .addNode('await_decision', awaitDecision)
    .addNode('await_creator', awaitCreator)
    .addEdge(START, 'freeze_revision')
    .addEdge('freeze_revision', 'await_decision')
    .addEdge('await_decision', 'await_creator')
    // A cycle: a reply freezes the next revision. Each invoke stops at the next interrupt,
    // so one resumed reply runs await_creator, then freeze_revision, then waits for a decision.
    .addEdge('await_creator', 'freeze_revision')
    .compile({ checkpointer: new MemorySaver() });
}

export function createDirector(): Director {
  const graph = buildDirectorGraph();
  let threadsStarted = 0;
  let currentThreadId: string | null = null;

  // Each step reads the pending wait and then resumes the graph. Those two awaits must not
  // interleave with another step, or one decision could be taken twice, or a late resume
  // could be read as the creator's reply. So steps run one at a time, in call order.
  let previousStep: Promise<unknown> = Promise.resolve();
  function runInTurn<T>(step: () => Promise<T>): Promise<T> {
    const thisStep = previousStep.then(step);
    // A step that throws still rejects for its caller, but must not block later steps.
    previousStep = thisStep.catch(() => undefined);
    return thisStep;
  }

  function configFor(threadId: string) {
    return { configurable: { thread_id: threadId } };
  }

  // The view is a projection of the graph's checkpoint; the director keeps no status of its own.
  async function read(): Promise<DirectorThreadView | null> {
    if (currentThreadId === null) return null;
    const snapshot = await graph.getState(configFor(currentThreadId));
    const values = snapshot.values as DirectorStateValues;
    // Every interrupt this graph raises is a DirectorWait (awaitDecision or awaitCreator),
    // so the loosely typed interrupt value is narrowed here, in one place.
    const pendingWait = snapshot.tasks[0]?.interrupts[0]?.value as DirectorWait | undefined;
    return {
      threadId: currentThreadId,
      goal: values.goal,
      replies: values.replies,
      runtime: selectedRuntime,
      limits: threadLimits,
      revisions: values.revisions,
      waitingFor: pendingWait ?? null,
    };
  }

  async function start(goal: string, evidence: Observation[]): Promise<StepOutcome> {
    const parsedGoal = creatorGoalSchema.safeParse(goal);
    if (!parsedGoal.success) {
      return { ok: false, code: 'invalid_input', reason: 'Write a goal of 1 to 500 characters.' };
    }
    if (evidence.length === 0) {
      return { ok: false, code: 'missing_evidence', reason: 'Keep at least one attempt before starting a thread.' };
    }

    // A new thread replaces the current one. The graph gets its own copy of the evidence,
    // so later changes to the caller's records cannot reach the frozen request.
    threadsStarted += 1;
    const threadId = `thread-${threadsStarted}`;
    const initialState = { goal: parsedGoal.data, replies: [], evidence: structuredClone(evidence), revisions: [] };
    await graph.invoke(initialState, configFor(threadId));
    currentThreadId = threadId;

    const view = await read();
    if (view === null) throw new Error('A started thread must have a view.');
    return { ok: true, view };
  }

  // The outcome was validated against the stored request by the collector (live-batch.ts)
  // before it reaches the graph; the graph never parses provider text. This step only checks
  // that the thread is waiting for exactly this request, so the resumed node can trust its input.
  async function deliverDecision(delivery: DecisionDelivery): Promise<StepOutcome> {
    const outOfTurn: StepOutcome = { ok: false, code: 'out_of_turn', reason: 'The thread is not waiting for this decision.' };
    const current = await read();
    if (current === null) return outOfTurn;
    const wait = current.waitingFor;
    if (wait?.kind !== 'decision' || wait.requestId !== delivery.requestId) return outOfTurn;

    // The graph keeps its own copy, so later changes to the caller's object cannot reach it.
    const resumeValue = structuredClone(delivery);
    await graph.invoke(new Command({ resume: resumeValue }), configFor(current.threadId));

    const view = await read();
    if (view === null) throw new Error('A resumed thread must have a view.');
    return { ok: true, view };
  }

  // Refusals are checked in a fixed order, and all before the graph resumes, so a refused
  // reply leaves the thread exactly as it was.
  async function reply(text: string, evidence: Observation[]): Promise<StepOutcome> {
    const current = await read();
    if (current === null || current.waitingFor?.kind !== 'creator') {
      return { ok: false, code: 'out_of_turn', reason: 'The thread is not waiting for your reply.' };
    }
    const parsedReply = creatorReplySchema.safeParse(text);
    if (!parsedReply.success) {
      return { ok: false, code: 'invalid_input', reason: 'Write a reply of 1 to 300 characters.' };
    }
    if (evidence.length === 0) {
      return { ok: false, code: 'missing_evidence', reason: 'Keep at least one attempt before replying.' };
    }
    if (current.revisions.length >= threadLimits.maxRevisions) {
      const reason = `This thread reached its limit of ${threadLimits.maxRevisions} revisions. Start a new thread.`;
      return { ok: false, code: 'revision_limit', reason };
    }

    // As in start(), the graph gets its own copy of the evidence.
    const resumeValue: CreatorReply = { text: parsedReply.data, evidence: structuredClone(evidence) };
    await graph.invoke(new Command({ resume: resumeValue }), configFor(current.threadId));

    const view = await read();
    if (view === null) throw new Error('A resumed thread must have a view.');
    return { ok: true, view };
  }

  return {
    start: (goal, evidence) => runInTurn(() => start(goal, evidence)),
    read,
    deliverDecision: (delivery) => runInTurn(() => deliverDecision(delivery)),
    reply: (text, evidence) => runInTurn(() => reply(text, evidence)),
  };
}
