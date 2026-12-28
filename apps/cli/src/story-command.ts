// The `story` command: propose a story from the source in a folder, read it, change it, approve
// it. docs/story-from-a-source.md explains it. The work is in story-folder.ts, which the web app
// uses too; this file reads the arguments and prints.
import { parseArgs } from 'node:util';
import { LONG_TEXT, printableLine, printableSentence } from '../../../packages/contracts/src/printable-text.ts';
import { AUDIENCES } from '../../../packages/contracts/src/brief.ts';
import { placeOfSource } from '../../../packages/contracts/src/story.ts';
import type { Story, StoryChange } from '../../../packages/contracts/src/story.ts';
import { shellWord } from '../../orchestrator/director/preview.ts';
import { dollarsRoundedUp } from '../../orchestrator/gateway/usage-ledger.ts';
import type { CliIo } from './cli.ts';
import { interruptedExitCode } from './plan-command.ts';
import type { InterruptSignal, PlanEnvironment } from './plan-command.ts';
import { approveStory, changeStory, previewStory, proposeStory, readStory } from './story-folder.ts';
import type { StoryCost, StoryMode, StoryPreviewResult, StoryRefusal, StoryRequest, StoryState, StoryWarning } from './story-results.ts';

export const STORY_USAGE_LINE =
  `Usage: npm run cli -- story <folder> [--audience ${AUDIENCES.join('|')} --outcome "<text>" (--preview | --stand-in | --confirm-cost <digest>)] ` +
  '[--remove <id>] [--reword "<id>=<text>"] [--approve] [--replace]';

const STOPPED_SENDING = 'Stopped waiting for the trace to be sent or saved, so it may be incomplete. The run itself had ended.';

const EXIT_OK = 0;
const EXIT_FAILED = 1;
const EXIT_USAGE = 2;

type StoryTask =
  | { kind: 'show' }
  | { kind: 'preview'; request: StoryRequest }
  | { kind: 'propose'; request: StoryRequest; mode: StoryMode }
  | { kind: 'change'; changes: StoryChange[] }
  | { kind: 'approve' };

interface StoryArguments {
  folder: string;
  task: StoryTask;
  replace: boolean;
}

// argv is what follows 'story'. Null for anything but one folder and at most one task.
function parseStoryArguments(argv: string[]): StoryArguments | null {
  let parsed;
  try {
    parsed = parseArgs({
      args: argv,
      allowPositionals: true,
      options: {
        audience: { type: 'string' },
        outcome: { type: 'string' },
        preview: { type: 'boolean' },
        'stand-in': { type: 'boolean' },
        'confirm-cost': { type: 'string' },
        remove: { type: 'string', multiple: true },
        reword: { type: 'string', multiple: true },
        approve: { type: 'boolean' },
        replace: { type: 'boolean' },
      },
    });
  } catch {
    return null;
  }
  const { positionals, values } = parsed;
  const [folder, ...others] = positionals;
  // A blank folder, often an unset shell variable, would otherwise mean the current one.
  if (folder === undefined || folder.trim() === '' || others.length > 0) {
    return null;
  }

  const tasks: (StoryTask | null)[] = [];
  const { audience, outcome } = values;
  const asksForStory = values.preview === true || values['stand-in'] === true || values['confirm-cost'] !== undefined;
  if (asksForStory !== (audience !== undefined) || asksForStory !== (outcome !== undefined)) {
    return null;
  }
  // The audience is checked with the outcome, where the refusal can say what is wrong.
  const request = { audience, outcome } as StoryRequest;
  if (values.preview === true) tasks.push({ kind: 'preview', request });
  if (values['stand-in'] === true) tasks.push({ kind: 'propose', request, mode: { kind: 'stand_in' } });
  if (values['confirm-cost'] !== undefined) tasks.push({ kind: 'propose', request, mode: { kind: 'paid', digest: values['confirm-cost'] } });
  if (values.remove !== undefined || values.reword !== undefined) tasks.push(changeTask(values.remove ?? [], values.reword ?? []));
  if (values.approve === true) tasks.push({ kind: 'approve' });
  const task = tasks.length === 0 ? { kind: 'show' as const } : tasks[0];
  return tasks.length > 1 || task === undefined || task === null ? null : { folder, task, replace: values.replace === true };
}

// 's2' is a point, 's2_1' a statement, and 'title' the title.
function changeTask(removals: string[], rewordings: string[]): StoryTask | null {
  const changes: StoryChange[] = [];
  // Reworded first, so that a removal cannot take away what a rewording names.
  for (const rewording of rewordings) {
    const split = rewording.indexOf('=');
    if (split < 1) {
      return null;
    }
    const id = rewording.slice(0, split);
    const text = rewording.slice(split + 1);
    if (id === 'title') {
      changes.push({ kind: 'reword_title', text });
    } else {
      changes.push(id.includes('_') ? { kind: 'reword_statement', statement_id: id, text } : { kind: 'reword_heading', point_id: id, text });
    }
  }
  for (const id of removals) {
    changes.push(id.includes('_') ? { kind: 'remove_statement', statement_id: id } : { kind: 'remove_point', point_id: id });
  }
  return { kind: 'change', changes };
}

export async function runStoryCommand(argv: string[], io: CliIo, environment: PlanEnvironment): Promise<number> {
  const args = parseStoryArguments(argv);
  if (args === null) {
    io.stderr.write(`${STORY_USAGE_LINE}\n`);
    return EXIT_USAGE;
  }
  const { folder, task, replace } = args;
  switch (task.kind) {
    case 'preview': {
      const preview = await previewStory(folder, task.request);
      return preview.status === 'refused' ? refuse(io, preview) : print(io, previewLines(preview, folder, task.request));
    }
    case 'propose':
      return propose(folder, task.request, task.mode, replace, io, environment);
    case 'show': {
      const reading = await readStory(folder);
      if (reading.status === 'not_proposed') {
        io.stderr.write(`There is no story in ${printableLine(folder, LONG_TEXT)} yet.\n${STORY_USAGE_LINE}\n`);
        return EXIT_FAILED;
      }
      return reading.status === 'refused' ? refuse(io, reading) : print(io, storyLines(reading));
    }
    case 'change': {
      const revision = await currentRevision(folder);
      const changed = typeof revision === 'number' ? await changeStory(folder, revision, task.changes) : revision;
      return changed.status === 'refused' ? refuse(io, changed) : print(io, storyLines(changed));
    }
    case 'approve': {
      const revision = await currentRevision(folder);
      const approved = typeof revision === 'number' ? await approveStory(folder, revision, { replace }) : revision;
      if (approved.status === 'refused') {
        return refuse(io, approved);
      }
      return print(io, [
        ...warningLines(approved.warnings),
        `Approved: ${approved.story.points.length} points.`,
        `Wrote ${approved.briefPath}`,
        `To make the slides: npm run cli -- brief ${shellWord(approved.briefPath)} --out ${shellWord(folder)}`,
      ]);
    }
  }
}

// The command acts on what is in the folder now; the check of revisions is for pages that stay open.
async function currentRevision(folder: string): Promise<number | StoryRefusal> {
  const reading = await readStory(folder);
  if (reading.status === 'not_proposed') {
    return { status: 'refused', code: 'no_story', message: 'There is no story in this folder yet.', cost: null };
  }
  return reading.status === 'refused' ? reading : reading.story.revision;
}

async function propose(folder: string, request: StoryRequest, mode: StoryMode, replace: boolean, io: CliIo, environment: PlanEnvironment): Promise<number> {
  const controller = new AbortController();
  let heardSignal: InterruptSignal | null = null;
  // The free stand-in ends at once, so only a paid run listens for Ctrl-C.
  const stopListening =
    mode.kind === 'paid'
      ? environment.onInterrupt?.((signal) => {
          heardSignal ??= signal;
          controller.abort();
        })
      : undefined;
  // From here on a signal, also the second one of a stopped run, ends only the waiting.
  const waitForTrace = (sending: Promise<string | null>) => {
    stopListening?.();
    return untilInterrupted(sending, environment.onInterrupt);
  };
  try {
    const { env, fetch, traceExporter } = environment;
    const result = await proposeStory(folder, request, mode, { env, fetch, signal: controller.signal, traceExporter, waitForTrace }, { replace });
    if (result.status === 'refused') {
      refuse(io, result);
      return heardSignal === null ? EXIT_FAILED : interruptedExitCode(heardSignal);
    }
    return print(io, [...result.notes, ...storyLines(result), ...(mode.kind === 'paid' ? [costLine(result.cost)] : [])]);
  } finally {
    stopListening?.();
  }
}

// The files are written by now, so nobody has to wait for a slow tracking server.
async function untilInterrupted(sending: Promise<string | null>, onInterrupt: PlanEnvironment['onInterrupt']): Promise<string | null> {
  let stopListening: (() => void) | undefined;
  const interrupted = new Promise<string>((resolve) => {
    stopListening = onInterrupt?.(() => resolve(STOPPED_SENDING));
  });
  try {
    return await Promise.race([sending, interrupted]);
  } finally {
    stopListening?.();
  }
}

// ── Printing ─────────────────────────────────────────────────────────────────

function print(io: CliIo, lines: string[]): number {
  io.stdout.write(`${lines.join('\n')}\n`);
  return EXIT_OK;
}

const CAN_BE_REPLACED: readonly string[] = ['would_replace_changes', 'would_replace_brief'];

function refuse(io: CliIo, refusal: StoryRefusal): number {
  const hint = CAN_BE_REPLACED.includes(refusal.code) ? ' Add --replace to allow it.' : '';
  io.stderr.write(`${printableSentence(refusal.message)}${hint}\n`);
  if (refusal.cost !== null) {
    io.stderr.write(`${costLine(refusal.cost)}\n`);
  }
  return EXIT_FAILED;
}

function costLine(cost: StoryCost): string {
  const known = `Cost of this run: $${cost.known.toFixed(4)}`;
  // Adding in another order can change the last binary digit.
  const isAllKnown = cost.atMost - cost.known < 1e-9;
  return isAllKnown ? known : `${known} known, and at most ${dollarsRoundedUp(cost.atMost)} with the requests whose cost is not known`;
}

function previewLines(preview: StoryPreviewResult, folder: string, request: StoryRequest): string[] {
  const read =
    preview.passagesRead === null
      ? `It is too long to read at once: a small model first picks what matters from its ${preview.passages} passages.`
      : `All ${preview.passages} passages are read.`;
  const flags = `--audience ${request.audience} --outcome ${shellWord(request.outcome)}`;
  return [
    `Price of a story from "${printableLine(preview.sourceTitle, LONG_TEXT)}". Nothing has been sent.`,
    read,
    ...gapLine(preview.gaps.length),
    `Estimate: $${preview.expectedCost.toFixed(4)}. At most: $${preview.maxCost.toFixed(4)}; the run stops before it can cost more.`,
    `Models: ${preview.models.join(', ')}. Prices: ${preview.priceSource}.`,
    `To run it: npm run cli -- story ${shellWord(folder)} ${flags} --confirm-cost ${preview.digest}`,
    `Digest: ${preview.digest}`,
  ];
}

function gapLine(count: number): string[] {
  return count === 0 ? [] : [`${count} ${count === 1 ? 'part' : 'parts'} of the source could not be read or trusted; the writer is told.`];
}

function storyLines({ status, story, warnings }: StoryState): string[] {
  const line = (text: string) => printableLine(text, LONG_TEXT);
  const writer = story.written_by.kind === 'stand_in' ? 'Copied by the free stand-in, not written by a model' : `Written by ${line(story.written_by.model)}`;
  const isPartlyRead = story.source.passages_read < story.source.passages;
  const points = story.points.flatMap((point) => [
    '',
    `${point.id}  ${line(point.heading)}${ownWordsMark(point.heading_own_words)}`,
    ...point.statements.flatMap((statement) => [
      `  ${statement.id}  ${line(statement.text)}${ownWordsMark(statement.own_words)}`,
      ...statement.quotes.map((quote) => `        "${line(quote.text)}" (${line(placeOfSource(quote.source))})`),
    ]),
  ]);
  return [
    `${line(story.title)}${ownWordsMark(story.title_own_words)}`,
    `For: ${story.request.audience}. Afterwards they can: ${line(story.request.outcome)}`,
    `${writer}, from ${line(story.source.title)}${isPartlyRead ? ` (${story.source.passages_read} of ${story.source.passages} passages)` : ''}. ${status === 'approved' ? 'Approved' : 'Not approved yet'}.`,
    ...points,
    ...section('Left out:', story.left_out.map(({ topic, reason }) => `  ${line(topic)}: ${line(reason)}`)),
    ...section('Taken out, because the source does not support it:', droppedLines(story, line)),
    ...warningLines(warnings),
  ];
}

function droppedLines(story: Story, line: (text: string) => string): string[] {
  return story.dropped.map(({ text, explanation }) => `  ${line(text)}: ${line(explanation)}`);
}

function section(title: string, lines: string[]): string[] {
  return lines.length === 0 ? [] : ['', title, ...lines];
}

function warningLines(warnings: readonly StoryWarning[]): string[] {
  return section('Check these against the source:', warnings.map(({ id, message }) => `  ${id}: ${message}`));
}

function ownWordsMark(isOwnWords: boolean): string {
  return isOwnWords ? '  (your words)' : '';
}
