import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Annotation, Command, MemorySaver, START, StateGraph, interrupt } from '@langchain/langgraph';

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
