// The page's voice buttons. Each one runs the `voice` command itself, so all that protects a paid
// run stays in force: the folder's lock, an approval that works once, recordings that are kept.
// Nothing about sending or approving is decided here.
import { z } from 'zod';
import { planFingerprint } from '../orchestrator/director/plan-fingerprint.ts';
import { dollarsRoundedUp } from '../orchestrator/gateway/usage-ledger.ts';
import type { CliIo } from '../cli/src/cli.ts';
import { readPlanFile } from '../cli/src/edit-files.ts';
import { ELEVENLABS_VOICE_ID, runVoiceCommand } from '../cli/src/voice-command.ts';
import type { VoiceTools } from '../cli/src/voice-command.ts';
import type { ShownPreview, VoiceEnvironment } from '../cli/src/voice-elevenlabs.ts';
import { readRequest, refusal } from './plan-actions.ts';
import type { FreeVoiceRequest, Refusal, VoicePreviewReply, VoicePreviewRequest, VoiceRunView, VoiceSendRequest } from './script-types.ts';

const fingerprint = z.string().max(64);
const voiceId = z.string().regex(ELEVENLABS_VOICE_ID, 'a voice id has 1 to 64 letters, digits, "-" or "_"');
const model = z.string().max(100);

const PreviewRequestSchema = z.strictObject({ base_fingerprint: fingerprint, voice: voiceId, model });
const SendRequestSchema = PreviewRequestSchema.extend({ digest: z.string().regex(/^[0-9a-f]{64}$/) });
const FreeRequestSchema = z.strictObject({ base_fingerprint: fingerprint, driver: z.enum(['say', 'silence']) });

export interface VoiceContext {
  folder: string;
  environment: VoiceEnvironment;
  tools: VoiceTools | undefined;
  // Where the command's own lines also go while it makes audio, so they are not lost with the page.
  terminal: CliIo;
}

export interface FinishedRun {
  exitCode: number;
  view: VoiceRunView;
}

// A voice run that may start: every check that can be made at once has passed.
export interface ReadyRun {
  run: () => Promise<FinishedRun>;
}

interface CommandOutput {
  exitCode: number;
  lines: string[];
}

async function runCommand(context: VoiceContext, options: string[], io: { repeatOnTerminal: boolean }, environment = context.environment): Promise<CommandOutput> {
  let printed = '';
  const collect = (stream: CliIo['stdout']) => ({
    write: (text: string) => {
      printed += text;
      if (io.repeatOnTerminal) {
        stream.write(text);
      }
    },
  });
  const { terminal, tools, folder } = context;
  const exitCode = await runVoiceCommand([folder, ...options], { stdout: collect(terminal.stdout), stderr: collect(terminal.stderr) }, { environment, tools });
  return { exitCode, lines: printed.split('\n').filter((line) => line !== '') };
}

// `--name=value`, because a voice id may start with '-'.
function paidOptions({ voice, model: modelId }: VoicePreviewRequest): string[] {
  return ['--driver=elevenlabs', `--voice=${voice}`, `--model=${modelId}`];
}

// The command reads the words from the file. They must be the ones on the page: a person approves
// what they see there.
async function findOtherPlan(folder: string, expected: string): Promise<Refusal | null> {
  const read = await readPlanFile(folder);
  if (!read.ok) {
    return refusal('refused', [read.issue.message]);
  }
  const isSamePlan = planFingerprint(read.value) === expected;
  return isSamePlan ? null : refusal('conflict', ['plan.json was changed since this page read it. Nothing was sent.']);
}

export async function previewPaidVoice(context: VoiceContext, body: unknown): Promise<VoicePreviewReply> {
  const read = readRequest(PreviewRequestSchema, body);
  if ('ok' in read) {
    return read;
  }
  const otherPlan = await findOtherPlan(context.folder, read.value.base_fingerprint);
  if (otherPlan !== null) {
    return otherPlan;
  }
  const previews: ShownPreview[] = [];
  const environment = { ...context.environment, onPreview: (shown: ShownPreview) => void previews.push(shown) };
  const { exitCode, lines } = await runCommand(context, paidOptions(read.value), { repeatOnTerminal: false }, environment);
  if (exitCode !== 0) {
    return refusal('refused', lines);
  }
  const shown = previews[0];
  if (shown === undefined) {
    return { ok: true, kind: 'complete', lines };
  }
  const { requests, maxCostUsd, digest } = shown.preview;
  return { ok: true, kind: 'preview', lines: shown.lines, sceneCount: requests, maxCost: dollarsRoundedUp(maxCostUsd), digest };
}

function readyRun(context: VoiceContext, options: string[]): ReadyRun {
  return {
    run: async () => {
      const { exitCode, lines } = await runCommand(context, options, { repeatOnTerminal: true });
      return { exitCode, view: { state: 'finished', succeeded: exitCode === 0, lines } };
    },
  };
}

export async function preparePaidVoice(context: VoiceContext, body: unknown): Promise<ReadyRun | Refusal> {
  const read = readRequest(SendRequestSchema, body);
  if ('ok' in read) {
    return read;
  }
  const send: VoiceSendRequest = read.value;
  const otherPlan = await findOtherPlan(context.folder, send.base_fingerprint);
  // The command compares the digest with what it would send now, and refuses any difference.
  return otherPlan ?? readyRun(context, [...paidOptions(send), `--confirm-cost=${send.digest}`]);
}

export async function prepareFreeVoice(context: VoiceContext, body: unknown, offered: readonly string[]): Promise<ReadyRun | Refusal> {
  const read = readRequest(FreeRequestSchema, body);
  if ('ok' in read) {
    return read;
  }
  const request: FreeVoiceRequest = read.value;
  if (!offered.includes(request.driver)) {
    return refusal('refused', ['The say program exists only on a Mac.']);
  }
  const otherPlan = await findOtherPlan(context.folder, request.base_fingerprint);
  return otherPlan ?? readyRun(context, [`--driver=${request.driver}`]);
}
