import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Annotation, Command, MemorySaver, START, StateGraph, interrupt } from '@langchain/langgraph';
import { prepareDemonstrationDecision } from './decision.ts';
import { createDirector, selectedRuntime, threadLimits } from './director-thread.ts';
import { attempt } from './test-attempts.ts';

// The Director thread relies on LangGraph pausing at interrupt() and resuming on the same
// thread_id. This test pins that behavior for the installed version, with no model or network.
test('pinned LangGraph pauses for a reply and resumes on the same thread offline', async () => {
  const State = Annotation.Root({
    notes: Annotation<string[]>(),
    reply: Annotation<string>(),
  });

  // `ask` pauses with a question; when resumed, interrupt() returns the reply.
  // The node re-runs from its first line on resume, so it only does the interrupt.
  function ask() {
    const reply = interrupt({ question: 'Which role?' }) as string;
    return { reply };
  }

  function record(state: typeof State.State) {
    return { notes: [...state.notes, `Reply: ${state.reply}`] };
  }

  const graph = new StateGraph(State)
    .addNode('ask', ask)
    .addNode('record', record)
    .addEdge(START, 'ask')
    .addEdge('ask', 'record')
    .compile({ checkpointer: new MemorySaver() });

  const config = { configurable: { thread_id: 'offline-check' } };
  const paused = await graph.invoke({ notes: [] }, config);
  assert.deepEqual(paused.notes, []);
  const waiting = await graph.getState(config);
  assert.deepEqual(waiting.tasks[0].interrupts[0].value, { question: 'Which role?' });
  const resumed = await graph.invoke(new Command({ resume: 'Viewer' }), config);
  assert.deepEqual(resumed.notes, ['Reply: Viewer']);
  const other = await graph.getState({ configurable: { thread_id: 'another-thread' } });
  assert.deepEqual(other.values, {});
});

test('a thread freezes the creator goal, evidence, runtime and limits and waits for a decision', async () => {
  const director = createDirector();
  const viewer = attempt('viewer', 1);
  const started = await director.start('  Compare what viewers and editors can open.  ', [viewer]);
  assert.ok(started.ok);
  const goal = 'Compare what viewers and editors can open.';
  const expectedRequest = prepareDemonstrationDecision([attempt('viewer', 1)], goal);
  const [revision] = started.view.revisions;
  assert.equal(started.view.threadId, 'thread-1');
  assert.equal(started.view.goal, goal);
  assert.deepEqual(revision, { number: 1, request: expectedRequest, reply: null });
  assert.deepEqual(started.view.waitingFor, { kind: 'decision', revision: 1, requestId: expectedRequest?.id });
  assert.deepEqual(started.view.runtime, selectedRuntime);
  assert.deepEqual(started.view.limits, threadLimits);
  // Later changes to the caller's record must not reach the frozen thread.
  viewer.environment.actorRole = 'editor';
  assert.deepEqual(await director.read(), started.view);
});

test('a thread needs a bounded goal and at least one kept attempt', async () => {
  const director = createDirector();
  for (const goal of ['', '   ', 'g'.repeat(501)]) {
    const refused = await director.start(goal, [attempt('viewer', 1)]);
    assert.deepEqual(refused, { ok: false, code: 'invalid_input', reason: 'Write a goal of 1 to 500 characters.' });
  }
  const empty = await director.start('Show the viewer boundary.', []);
  assert.deepEqual(empty, { ok: false, code: 'missing_evidence', reason: 'Keep at least one attempt before starting a thread.' });
  assert.equal(await director.read(), null);
});

test('starting again replaces the current thread and leaves a new frozen request', async () => {
  const director = createDirector();
  const first = await director.start('Show the viewer boundary.', [attempt('viewer', 1)]);
  const second = await director.start('Show what editors can change.', [attempt('editor', 2)]);
  assert.ok(first.ok && second.ok);
  assert.equal(second.view.threadId, 'thread-2');
  assert.notEqual(second.view.revisions[0].request.id, first.view.revisions[0].request.id);
  assert.deepEqual(await director.read(), second.view);
});
