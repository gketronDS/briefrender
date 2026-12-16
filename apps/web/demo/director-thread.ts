// The Director thread: a small LangGraph that freezes a creator-written goal with the kept
// evidence and then waits for a decision. The graph only sequences waits. Approval, batch
// receipts, evidence selection and result validation stay in the server code outside it.
import { Annotation, END, MemorySaver, START, StateGraph, interrupt } from '@langchain/langgraph';
import { z } from 'zod';
import type { Observation } from './contracts.ts';
import { prepareDemonstrationDecision } from './decision.ts';
import type { DemonstrationDecisionRequest } from './decision.ts';
import { decisionModel } from './message-batch.ts';

export const creatorGoalSchema = z.string().trim().min(1).max(500);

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

export interface DirectorRevision {
  number: number;
  request: DemonstrationDecisionRequest;
  reply: string | null;
}

export type DirectorWait = { kind: 'decision'; revision: number; requestId: string };

export interface DirectorThreadView {
  threadId: string;
  goal: string;
  replies: string[];
  runtime: typeof selectedRuntime;
  limits: typeof threadLimits;
  revisions: DirectorRevision[];
  waitingFor: DirectorWait | null;
}

// 'out_of_turn' and 'revision_limit' are used by the reply and decision steps that follow.
export type StepRefusal = 'invalid_input' | 'missing_evidence' | 'out_of_turn' | 'revision_limit';

export type StepOutcome =
  | { ok: true; view: DirectorThreadView }
  | { ok: false; code: StepRefusal; reason: string };

export interface Director {
  start(goal: string, evidence: Observation[]): Promise<StepOutcome>;
  read(): Promise<DirectorThreadView | null>;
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
  const request = prepareDemonstrationDecision(state.evidence, state.goal);
  if (request === null) {
    // start() refuses empty evidence before the graph runs, so this is a programming error.
    throw new Error('freeze_revision needs at least one kept attempt.');
  }
  const revision: DirectorRevision = {
    number: state.revisions.length + 1,
    request,
    reply: state.replies.at(-1) ?? null,
  };
  return { revisions: [...state.revisions, revision] };
}

function awaitDecision(state: DirectorStateValues): Partial<DirectorStateValues> {
  // LangGraph re-runs a resumed node from its first line, so nothing happens before the
  // interrupt. The decision step that follows records the delivered decision after it.
  const latest = state.revisions[state.revisions.length - 1];
  const wait: DirectorWait = { kind: 'decision', revision: latest.number, requestId: latest.request.id };
  interrupt(wait);
  return {};
}

function buildDirectorGraph() {
  // MemorySaver keeps thread state in this process: it lives as long as the scene's selection
  // and prepared request do, and is gone after a server restart. Durable waits belong to FAC-70.
  return new StateGraph(DirectorState)
    .addNode('freeze_revision', freezeRevision)
    .addNode('await_decision', awaitDecision)
    .addEdge(START, 'freeze_revision')
    .addEdge('freeze_revision', 'await_decision')
    .addEdge('await_decision', END)
    .compile({ checkpointer: new MemorySaver() });
}

export function createDirector(): Director {
  const graph = buildDirectorGraph();
  let threadsStarted = 0;
  let currentThreadId: string | null = null;

  function configFor(threadId: string) {
    return { configurable: { thread_id: threadId } };
  }

  // The view is a projection of the graph's checkpoint; the director keeps no status of its own.
  async function read(): Promise<DirectorThreadView | null> {
    if (currentThreadId === null) return null;
    const snapshot = await graph.getState(configFor(currentThreadId));
    const values = snapshot.values as DirectorStateValues;
    // The only interrupt this graph raises is the DirectorWait built in awaitDecision,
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

  return { start, read };
}
