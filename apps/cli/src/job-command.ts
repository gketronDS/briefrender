// The `job` commands: they start work on a saved project that goes on without this terminal,
// follow it, stop it, let it go on, and run the worker that does it. cli.ts loads this file only
// for `job`, because it brings the database driver with it. See docs/background-jobs.md.
import type { JobView } from '../../../packages/server/src/jobs/job-types.ts';
import { readJob, readLatestJob } from '../../../packages/server/src/jobs/read-job.ts';
import { cancelJob, resumeJob } from '../../../packages/server/src/jobs/request-job.ts';
import { LOCAL_PRINCIPAL } from '../../../packages/server/src/ports.ts';
import type { ProjectServices } from '../../../packages/server/src/projects/project-services.ts';
import type { CliIo } from './cli.ts';
import { resendCode } from './job-approval.ts';
import { JOB_USAGE_LINES, parseJobArguments } from './job-arguments.ts';
import type { JobArguments } from './job-arguments.ts';
import { followJob } from './job-follow.ts';
import { JOB_COMMAND, canGoOn, endingLines, resumeLines, statusLines, workerAdvice } from './job-lines.ts';
import { planProject } from './job-plan.ts';
import { workOnJobs } from './job-worker.ts';
import { interruptedExitCode } from './plan-command.ts';
import type { InterruptSignal, PlanEnvironment } from './plan-command.ts';
import { EXIT_FAILED, EXIT_OK, printFailure, printLines } from './project-output.ts';
import { refusalForError } from './project-refusal.ts';
import { connectProjects, readProjectSettings } from './project-services.ts';
import type { ConnectOptions } from './project-services.ts';

const EXIT_USAGE = 2;

export interface JobTestOptions extends ConnectOptions {
  pollMs?: number;
}

interface Context {
  io: CliIo;
  environment: PlanEnvironment;
  services: ProjectServices;
  pollMs?: number;
}

// argv is what follows 'job'.
export async function runJobCommand(argv: string[], io: CliIo, environment: PlanEnvironment, testOptions: JobTestOptions = {}): Promise<number> {
  const args = parseJobArguments(argv);
  if (args === null) {
    printLines(io.stderr, JOB_USAGE_LINES.map((line, index) => (index === 0 ? line : line.replace('Usage: ', '       '))));
    return EXIT_USAGE;
  }
  const { pollMs, ...connectOptions } = testOptions;
  const options: ConnectOptions = { sayWaiting: () => printLines(io.stderr, ['Waiting for the database ...']), ...connectOptions };
  const connected = await connectProjects(readProjectSettings(environment.env), options);
  if (connected.status === 'refused') {
    return printFailure(io, connected);
  }
  let exitCode = EXIT_FAILED;
  try {
    exitCode = await runConnected(args, { io, environment, services: connected.services, pollMs });
  } catch (error) {
    exitCode = printFailure(io, refusalForError(error));
    if (startsWork(args)) {
      // The answer of the database may be what was lost, and not the request.
      printLines(io.stderr, [`It is not known whether the work was started. Look before you do anything else: ${JOB_COMMAND} status ${args.projectId}`]);
    }
  }
  const closing = connected.close();
  if (args.command === 'follow' && exitCode > EXIT_USAGE) {
    // Ended by Ctrl-C. A question that the database has not answered would hold up the closing.
    closing.catch(() => {});
  } else {
    await closing;
  }
  return exitCode;
}

function startsWork(args: JobArguments): args is Extract<JobArguments, { command: 'plan' | 'resume' }> {
  return args.command === 'resume' || (args.command === 'plan' && args.how.kind !== 'price');
}

async function runConnected(args: JobArguments, context: Context): Promise<number> {
  if (args.command === 'work') {
    return runWork(context);
  }
  if (args.command === 'plan') {
    return runPlan(args, context);
  }
  const { io, services } = context;
  const job = await readLatestJob(services.database, LOCAL_PRINCIPAL, args.projectId);
  if (job === null) {
    return printProblem(io, 'There is no saved project with this id, or no work was ever started for it.');
  }
  switch (args.command) {
    case 'status':
      printLines(io.stdout, statusLines(job));
      return EXIT_OK;
    case 'follow':
      return runFollow(job, context);
    case 'stop':
      return runStop(job, context);
    case 'resume':
      return runResume(job, args.code, context);
  }
}

function printProblem(io: CliIo, ...lines: string[]): number {
  printLines(io.stderr, lines);
  return EXIT_FAILED;
}

interface Interruption {
  // Aborted by the first Ctrl-C.
  stop: AbortSignal;
  // Which signal it was, for the exit code.
  heard(): InterruptSignal | null;
  stopListening(): void;
}

function listenForInterrupt(onInterrupt: PlanEnvironment['onInterrupt'], onFirst?: () => void): Interruption {
  const stopping = new AbortController();
  let heard: InterruptSignal | null = null;
  const stopListening = onInterrupt?.((signal) => {
    if (heard === null) {
      heard = signal;
      onFirst?.();
      stopping.abort();
    }
  });
  return { stop: stopping.signal, heard: () => heard, stopListening: () => stopListening?.() };
}

async function runWork({ io, environment, services, pollMs }: Context): Promise<number> {
  const log = (line: string): void => printLines(io.stdout, [line]);
  const interruption = listenForInterrupt(environment.onInterrupt, () => {
    log('Stopping. Answers that are already on their way are waited for, because they are paid for. That can take a few minutes.');
  });
  try {
    const problem = await workOnJobs(services, environment, { stop: interruption.stop, log, pollMs });
    if (problem !== null) {
      return printProblem(io, problem);
    }
    log('Stopped.');
    // 0 for an ordinary end: Ctrl-C is how this command is meant to end.
    return EXIT_OK;
  } finally {
    interruption.stopListening();
  }
}

async function runPlan({ projectId, how }: Extract<JobArguments, { command: 'plan' }>, { io, services }: Context): Promise<number> {
  const answer = await planProject(services, LOCAL_PRINCIPAL, projectId, how);
  switch (answer.status) {
    case 'refused':
      return printProblem(io, ...answer.lines);
    case 'price':
      printLines(io.stdout, answer.lines);
      return EXIT_OK;
    case 'started':
      printLines(io.stdout, ['Started. It goes on when you close this terminal.', ...followAdvice(answer.job)]);
      return EXIT_OK;
  }
}

function followAdvice(job: JobView): string[] {
  return [workerAdvice(job), `To watch it: ${JOB_COMMAND} follow ${job.projectId}`];
}

async function runFollow(job: JobView, { io, environment, services, pollMs }: Context): Promise<number> {
  const interruption = listenForInterrupt(environment.onInterrupt);
  try {
    const say = (line: string): void => printLines(io.stdout, [line]);
    const read = () => readJob(services.database, LOCAL_PRINCIPAL, job.id);
    const end = await followJob({ read, say, stop: interruption.stop, pollMs });
    if (end.how === 'gone') {
      return printProblem(io, 'The project was deleted, and its work with it.');
    }
    if (end.how === 'interrupted') {
      const { isStopping } = end.last ?? job;
      say(isStopping ? 'You no longer watch it. It is still stopping.' : `You no longer watch it, but it goes on. To stop it: ${JOB_COMMAND} stop ${job.projectId}`);
      return interruptedExitCode(interruption.heard() ?? 'SIGINT');
    }
    const { last } = end;
    printLines(io.stdout, last.state === 'cancelled' ? ['It was stopped.', ...endingLines(last)] : endingLines(last));
    return last.state === 'succeeded' ? EXIT_OK : EXIT_FAILED;
  } finally {
    interruption.stopListening();
  }
}

async function runStop(job: JobView, { io, services }: Context): Promise<number> {
  if (job.state === 'cancelled') {
    printLines(io.stdout, ['It was stopped already.']);
    return EXIT_OK;
  }
  const result = await cancelJob(services.database, LOCAL_PRINCIPAL, job.id);
  if (result.status === 'refused') {
    return printProblem(io, result.refusal.message);
  }
  if (result.job.state === 'succeeded') {
    return printProblem(io, 'It was already done, so there is nothing to stop.');
  }
  printLines(io.stdout, stoppedLines(result.job));
  return EXIT_OK;
}

function stoppedLines(job: JobView): string[] {
  if (job.state === 'cancelled') {
    return ['Stopped.'];
  }
  return job.isAbandoned
    ? ['Nothing new is sent. Its worker has gone silent, so it ends when another one looks at it.', workerAdvice(job)]
    : ['It stops as soon as the requests under way have their answers. Nothing new is sent.'];
}

async function runResume(job: JobView, code: string | null, { io, services }: Context): Promise<number> {
  if (job.isStopping) {
    return printProblem(io, 'It is being stopped, so it cannot go on.');
  }
  const { state } = job;
  const isWaiting = state === 'failed' || state === 'needs_input';
  if (isWaiting && !canGoOn(job)) {
    return printProblem(io, ...(job.problem?.messages ?? []), ...resumeLines(job));
  }
  if (isWaiting && job.resend.requests > 0 && code !== resendCode(job)) {
    const reason = code === null ? [] : ['This code does not fit what would be sent again now.'];
    return printProblem(io, ...reason, 'Nothing was sent.', ...resumeLines(job));
  }
  // Any other state is answered here, and nothing is started then.
  const result = await resumeJob(services.database, LOCAL_PRINCIPAL, job.id, job.resend);
  if (result.status === 'refused') {
    return printProblem(io, result.refusal.message);
  }
  printLines(io.stdout, [isWaiting ? 'It goes on.' : 'It is already going on.', ...followAdvice(result.job)]);
  return EXIT_OK;
}
