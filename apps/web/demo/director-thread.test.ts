import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Annotation, Command, MemorySaver, START, StateGraph, interrupt } from '@langchain/langgraph';
import { prepareDemonstrationDecision } from './decision.ts';
import type { DemonstrationDecisionRequest } from './decision.ts';
import type { DemonstrationResult } from './demonstration-result.ts';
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
  assert.deepEqual(revision, { number: 1, request: expectedRequest, reply: null, outcome: null });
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

// A valid single-case proposal for the given stored request: it names the request's basis
// and cites the first observation, as the collector's validation requires.
function proposalFor(request: DemonstrationDecisionRequest): DemonstrationResult {
  const firstProbeId = request.assignment.observations[0].probeId;
  const viewerCase = {
    id: 'viewer', purpose: 'Show the access limit', setup: 'Viewer role',
    actionOrChange: 'Open workspace settings', resultToShow: 'Access denied', dataOrigin: 'observed' as const,
    material: { kind: 'available' as const, evidence: [firstProbeId] },
  };
  const design = { basis: request.basis, cases: [viewerCase], relations: [], qualifications: [], omissions: [] };
  return { kind: 'proposal', evidenceRefs: [firstProbeId], payload: { kind: 'demonstration_design', design } };
}

test('a delivered decision becomes the revision outcome and opens a scoped question', async () => {
  const director = createDirector();
  const started = await director.start('Compare the roles.', [attempt('viewer', 1), attempt('editor', 2)]);
  assert.ok(started.ok);
  const request = started.view.revisions[0].request;
  const stale = await director.deliverDecision({ requestId: 'sha256:another-request', summary: 'Validated: proposal' });
  assert.deepEqual(stale, { ok: false, code: 'out_of_turn', reason: 'The thread is not waiting for this decision.' });
  assert.deepEqual(await director.read(), started.view);

  const delivery = { requestId: request.id, summary: 'Validated: proposal', result: proposalFor(request) };
  const decided = await director.deliverDecision(delivery);
  assert.ok(decided.ok);
  assert.deepEqual(decided.view.revisions[0].outcome, delivery);
  assert.deepEqual(decided.view.waitingFor, { kind: 'creator', revision: 1,
    question: 'Reply to change this demonstration, or keep it as the recommendation for capture.' });
  // A second poll of the same finished submission must not change the thread.
  const repeated = await director.deliverDecision(delivery);
  assert.deepEqual(repeated, { ok: false, code: 'out_of_turn', reason: 'The thread is not waiting for this decision.' });
  assert.deepEqual(await director.read(), decided.view);
});

test('the question comes from the outcome, including the runtime asking for input', async () => {
  const cases: [DemonstrationResult | undefined, string][] = [
    [{ kind: 'needs_input', question: 'Which role matters most to this viewer?' }, 'Which role matters most to this viewer?'],
    [{ kind: 'needs_evidence', requirements: ['Observe an editor attempt.'] }, 'The Director needs more evidence. Keep the missing attempts, then reply to continue.'],
    [{ kind: 'unsupported', gaps: ['No billing behavior was observed.'] }, 'The Director cannot support this goal from the observed evidence. Reply to narrow it.'],
    [undefined, 'No validated decision arrived. Reply to prepare another request.'],
  ];
  for (const [result, question] of cases) {
    const director = createDirector();
    const started = await director.start('Compare the roles.', [attempt('viewer', 1)]);
    assert.ok(started.ok);
    const requestId = started.view.revisions[0].request.id;
    const decided = await director.deliverDecision({ requestId, summary: 'Checked', result });
    assert.ok(decided.ok);
    assert.deepEqual(decided.view.waitingFor, { kind: 'creator', revision: 1, question });
  }
  const idle = await createDirector().deliverDecision({ requestId: 'sha256:any', summary: 'Checked' });
  assert.deepEqual(idle, { ok: false, code: 'out_of_turn', reason: 'The thread is not waiting for this decision.' });
});

test('two overlapping deliveries of the same decision are taken exactly once', async () => {
  const director = createDirector();
  const started = await director.start('Compare the roles.', [attempt('viewer', 1)]);
  assert.ok(started.ok);
  const requestId = started.view.revisions[0].request.id;
  const outcomes = await Promise.all([
    director.deliverDecision({ requestId, summary: 'A' }),
    director.deliverDecision({ requestId, summary: 'B' }),
  ]);
  const taken = outcomes.filter((outcome) => outcome.ok);
  const refused = outcomes.filter((outcome) => !outcome.ok);
  assert.equal(taken.length, 1);
  assert.deepEqual(refused, [{ ok: false, code: 'out_of_turn', reason: 'The thread is not waiting for this decision.' }]);
  const takenSummary = outcomes[0].ok ? 'A' : 'B';
  const current = await director.read();
  assert.equal(current?.revisions[0].outcome?.summary, takenSummary);

  // Overlapping starts also run in call order: the later call's thread is the current one.
  const [, later] = await Promise.all([
    director.start('Show the viewer boundary.', [attempt('viewer', 1)]),
    director.start('Show what editors can change.', [attempt('editor', 2)]),
  ]);
  assert.ok(later.ok);
  assert.deepEqual(await director.read(), later.view);
});

test('a reply on the same thread freezes a new revision with a changed basis', async () => {
  const director = createDirector();
  const evidence = [attempt('viewer', 1), attempt('editor', 2)];
  const started = await director.start('Compare the roles.', evidence);
  assert.ok(started.ok);
  const first = started.view.revisions[0];
  await director.deliverDecision({ requestId: first.request.id, summary: 'Validated: proposal', result: proposalFor(first.request) });
  const replied = await director.reply('  Show only the Viewer.  ', evidence);
  assert.ok(replied.ok);
  const [kept, second] = replied.view.revisions;
  assert.equal(replied.view.threadId, started.view.threadId);
  assert.deepEqual(replied.view.replies, ['Show only the Viewer.']);
  assert.equal(kept.outcome?.summary, 'Validated: proposal');
  assert.deepEqual(kept.request, first.request);
  assert.equal(second.number, 2);
  assert.equal(second.reply, 'Show only the Viewer.');
  assert.equal(second.outcome, null);
  assert.deepEqual(second.request, prepareDemonstrationDecision(evidence, 'Compare the roles.', ['Show only the Viewer.']));
  assert.notEqual(second.request.id, first.request.id);
  assert.notEqual(second.request.basis.brief, first.request.basis.brief);
  assert.equal(second.request.basis.evidence, first.request.basis.evidence);
  assert.deepEqual(replied.view.waitingFor, { kind: 'decision', revision: 2, requestId: second.request.id });
});

test('the thread refuses out-of-turn, unbounded and over-limit replies without changing', async () => {
  const director = createDirector();
  const evidence = [attempt('viewer', 1)];
  const started = await director.start('Show the viewer boundary.', evidence);
  assert.ok(started.ok);
  const early = await director.reply('Show only the Viewer.', evidence);
  assert.deepEqual(early, { ok: false, code: 'out_of_turn', reason: 'The thread is not waiting for your reply.' });
  assert.deepEqual(await director.read(), started.view);

  const requestId = () => director.read().then(view => view!.revisions.at(-1)!.request.id);
  await director.deliverDecision({ requestId: await requestId(), summary: 'Rejected: Unknown evidence: run-9/obs-1' });
  for (const text of ['', '   ', 'r'.repeat(301)]) {
    const refused = await director.reply(text, evidence);
    assert.deepEqual(refused, { ok: false, code: 'invalid_input', reason: 'Write a reply of 1 to 300 characters.' });
  }
  const noEvidence = await director.reply('Try again.', []);
  assert.deepEqual(noEvidence, { ok: false, code: 'missing_evidence', reason: 'Keep at least one attempt before replying.' });
  for (let revision = 2; revision <= 5; revision++) {
    assert.ok((await director.reply(`Reply ${revision}`, evidence)).ok);
    await director.deliverDecision({ requestId: await requestId(), summary: 'Checked' });
  }
  const sixth = await director.reply('One more.', evidence);
  assert.deepEqual(sixth, { ok: false, code: 'revision_limit', reason: 'This thread reached its limit of 5 revisions. Start a new thread.' });
});

test('replies change the brief basis and a reply-free request keeps its exact bytes', () => {
  const evidence = [attempt('viewer', 1)];
  const plain = prepareDemonstrationDecision(evidence, 'Show the viewer boundary.');
  const explicit = prepareDemonstrationDecision(evidence, 'Show the viewer boundary.', []);
  assert.equal(JSON.stringify(explicit), JSON.stringify(plain));
  assert.equal(JSON.stringify(plain).includes('creatorReplies'), false);
  const revised = prepareDemonstrationDecision(evidence, 'Show the viewer boundary.', ['Add the editor.']);
  assert.deepEqual(revised?.assignment.creatorReplies, ['Add the editor.']);
  assert.equal(revised?.assignment.limits.at(-1),
    'Apply creatorReplies in order. A later reply overrides the goal and earlier replies where they conflict.');
  assert.notEqual(revised?.basis.brief, plain?.basis.brief);
  assert.equal(revised?.basis.evidence, plain?.basis.evidence);
  assert.notEqual(revised?.id, plain?.id);
});
