// The planner as a thin LangGraph graph: four nodes (annotate, outline, narrate, assemble)
// run one after another, each calling the same stage function planDeck calls.
//
// What LangGraph adds here is small: the command reads the graph's stream to print one
// line as each step finishes, and the graph is the named place where checkpoint and
// resume (MemorySaver), human interrupts (interrupt) and per-node retry policies would go
// later. None of those is used in this step: no checkpointer, no interrupts, no retry
// policy, no LangChain model classes (the reply cache already makes a rerun cost only
// what is missing). Without this file, planDeck does the same work; replacing the graph
// means deleting this file and calling planDeck.
import type { BaseCallbackHandler } from '@langchain/core/callbacks/base';
import { Annotation, END, START, StateGraph } from '@langchain/langgraph';
import type { Deck } from '../../../packages/contracts/src/deck.ts';
import type { VideoPlan } from '../../../packages/contracts/src/video-plan.ts';
import type { ModelGateway } from '../gateway/model-gateway.ts';
import { annotateDeck } from './annotate.ts';
import { assembleVideoPlan } from './assemble.ts';
import type { SceneGroup, SceneNarration } from './assemble.ts';
import { narrateScenes } from './narrate.ts';
import { normalizeSceneGroups, requestOutline } from './outline.ts';
import { checkPlanInputs } from './plan-deck.ts';
import type { PlanSettings } from './plan-settings.ts';

// LangChain sends traces to LangSmith, a third-party service, when any of these is set
// (read in @langchain/core/dist/utils/callbacks.js). A trace would carry the deck's text,
// so the command refuses to plan while one is set.
export const TRACING_ENVIRONMENT_VARIABLES = [
  'LANGSMITH_TRACING_V2',
  'LANGCHAIN_TRACING_V2',
  'LANGSMITH_TRACING',
  'LANGCHAIN_TRACING',
] as const;

// The tracing variables that are turned on: set, not empty and not 'false'.
export function tracingVariablesSet(env: Readonly<Record<string, string | undefined>>): string[] {
  return TRACING_ENVIRONMENT_VARIABLES.filter((name) => {
    const value = env[name];
    return value !== undefined && value !== '' && value !== 'false';
  });
}

export type DirectorStep = 'annotate' | 'outline' | 'narrate' | 'assemble';

// What a trace calls the whole graph; without it LangGraph's default name is 'LangGraph'.
const DIRECTOR_RUN_NAME = 'briefrender.plan';

const DIRECTOR_STEPS: readonly DirectorStep[] = ['annotate', 'outline', 'narrate', 'assemble'];

function isDirectorStep(name: string): name is DirectorStep {
  return (DIRECTOR_STEPS as readonly string[]).includes(name);
}

// The graph's state. Each node returns the fields it fills; LangGraph keeps the last value
// of each. Every field but `deck` is null until its node has run.
const DirectorState = Annotation.Root({
  deck: Annotation<Deck>(),
  annotatedDeck: Annotation<Deck | null>(),
  // The outline text (the model's narrative spine). Not called `outline`, as the brief
  // has it: LangGraph refuses a state field with the same name as a node.
  outlineText: Annotation<string | null>(),
  groups: Annotation<SceneGroup[] | null>(),
  narrations: Annotation<SceneNarration[] | null>(),
  plan: Annotation<VideoPlan | null>(),
});

type DirectorStateValue = typeof DirectorState.State;

// A value an earlier node fills. The edges run the nodes in order, so a missing one is a
// bug in this file, not a user error.
function filled<T>(value: T | null, field: string): T {
  if (value === null) {
    throw new Error(`the director graph reached a step before ${field} was filled`);
  }
  return value;
}

export function buildDirectorGraph(gateway: ModelGateway, settings: PlanSettings) {
  async function annotateNode(state: DirectorStateValue) {
    const annotatedDeck = await annotateDeck(state.deck, gateway, settings.annotate, settings.factBackedElementIds);
    return { annotatedDeck };
  }

  // The outline request and the rules that turn its reply into scene groups.
  async function outlineNode(state: DirectorStateValue) {
    const annotatedDeck = filled(state.annotatedDeck, 'annotatedDeck');
    const outlineReply = await requestOutline(annotatedDeck, gateway, settings.outline, settings.blockIdByPartId);
    const groups = normalizeSceneGroups(annotatedDeck, outlineReply);
    return { outlineText: outlineReply.outline, groups };
  }

  async function narrateNode(state: DirectorStateValue) {
    const annotatedDeck = filled(state.annotatedDeck, 'annotatedDeck');
    const groups = filled(state.groups, 'groups');
    const outlineText = filled(state.outlineText, 'outlineText');
    const narrations = await narrateScenes(gateway, annotatedDeck, groups, outlineText, settings);
    return { narrations };
  }

  async function assembleNode(state: DirectorStateValue) {
    const plan = assembleVideoPlan({
      deck: filled(state.annotatedDeck, 'annotatedDeck'),
      groups: filled(state.groups, 'groups'),
      outline: filled(state.outlineText, 'outlineText'),
      narrations: filled(state.narrations, 'narrations'),
      jobId: settings.jobId,
      blockIdByPartId: settings.blockIdByPartId,
      // Voice is chosen in a later step.
      voiceId: null,
    });
    return { plan };
  }

  return new StateGraph(DirectorState)
    .addNode('annotate', annotateNode)
    .addNode('outline', outlineNode)
    .addNode('narrate', narrateNode)
    .addNode('assemble', assembleNode)
    .addEdge(START, 'annotate')
    .addEdge('annotate', 'outline')
    .addEdge('outline', 'narrate')
    .addEdge('narrate', 'assemble')
    .addEdge('assemble', END)
    .compile();
}

// Runs the graph and returns the plan. `onStepDone` is called with each step's name as it
// finishes, in order. A stage's error reaches the caller as it was thrown. `callbacks` are
// LangChain handlers told when the graph and each node start and end (used for tracing).
export async function runDirector(
  deck: Deck,
  gateway: ModelGateway,
  settings: PlanSettings,
  onStepDone?: (step: DirectorStep) => void,
  callbacks: BaseCallbackHandler[] = [],
): Promise<VideoPlan> {
  // The same checks planDeck makes, before any node runs, so a bad deck or setting costs nothing.
  checkPlanInputs(deck, settings);

  const graph = buildDirectorGraph(gateway, settings);
  const input = { deck, annotatedDeck: null, outlineText: null, groups: null, narrations: null, plan: null };
  // 'updates' yields one chunk per finished node: { <node name>: <the fields it returned> }.
  const updates = await graph.stream(input, { streamMode: 'updates', runName: DIRECTOR_RUN_NAME, callbacks });

  let plan: VideoPlan | null = null;
  for await (const update of updates) {
    // The last node's update carries the plan.
    plan = update.assemble?.plan ?? plan;
    // Only the four steps are reported; any other key LangGraph might add is ignored.
    for (const name of Object.keys(update)) {
      if (isDirectorStep(name)) {
        onStepDone?.(name);
      }
    }
  }
  return filled(plan, 'plan');
}
