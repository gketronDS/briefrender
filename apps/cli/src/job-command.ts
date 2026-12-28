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
import { JOB_COMMAND, WORKER_ADVICE, endingLines, resumeLines, statusLines } from './job-lines.ts';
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
  try {
    return await runConnected(args, { io, environment, services: connected.services, pollMs });
  } catch (error) {
    return printFailure(io, refusalForError(error));
  } finally {
    await connected.close();
  }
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

function printProblem(io: CliIo, message: string): number {
  printLines(io.stderr, [message]);
  return EXIT_FAILED;
}

// Ctrl-C as a signal that stops the work, and the exit code that belongs to it.
function stopOnInterrupt(onInterrupt: PlanEnvironment['onInterrupt'], onFirst: () => void = () => {}) {
  const stopping = new AbortController();
  let heard: InterruptSignal | null = null;
  const stopListening = onInterrupt?.((signal) => {
    if (heard === null) {
      heard = signal;
      onFirst();
      stopping.abort();
    }
  });
  return { stop: stopping.signal, heard: () => heard, stopListening: () => stopListening?.() };
}

async function runWork({ io, environment, services, pollMs }: Context): Promise<number> {
  const log = (line: string): void => printLines(io.stdout, [line]);
  const interruption = stopOnInterrupt(environment.onInterrupt, () => {
    log('Stopping. Answers that are already on their way are waited for, because they are paid for.');
  });
  try {
    log('Waiting for jobs. Press Ctrl-C to stop.');
    await workOnJobs(services, environment, { stop: interruption.stop, log, pollMs });
    log('Stopped. A job that was not finished is back in the queue.');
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
      return printProblem(io, answer.message);
    case 'price':
      printLines(io.stdout, answer.lines);
      return EXIT_OK;
    case 'started':
      printLines(io.stdout, ['Started. It goes on when you close this terminal.', ...followAdvice(projectId)]);
      return EXIT_OK;
  }
}

function followAdvice(projectId: string | null): string[] {
  return [WORKER_ADVICE, `To watch it: ${JOB_COMMAND} follow ${projectId}`];
}

async function runFollow(job: JobView, { io, environment, services, pollMs }: Context): Promise<number> {
  const interruption = stopOnInterrupt(environment.onInterrupt);
  try {
    const say = (line: string): void => printLines(io.stdout, [line]);
    const read = () => readJob(services.database, LOCAL_PRINCIPAL, job.id);
    const last = await followJob({ read, say, stop: interruption.stop, pollMs });
    const signal = interruption.heard();
    if (last === null) {
      return printProblem(io, 'The project was deleted, and its work with it.');
    }
    if (signal !== null && (last.state === 'queued' || last.state === 'running')) {
      say(`The work goes on. To stop it: ${JOB_COMMAND} stop ${job.projectId}`);
      return interruptedExitCode(signal);
    }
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
  printLines(io.stdout, [result.job.state === 'cancelled' ? 'Stopped.' : 'It stops as soon as the requests under way have their answers. Nothing new is sent.']);
  return EXIT_OK;
}

async function runResume(job: JobView, code: string | null, { io, services }: Context): Promise<number> {
  const canResume = job.state === 'failed' || job.state === 'needs_input';
  // Any other state is answered by resumeJob, which starts nothing then.
  if (canResume && job.resend.requests > 0 && code !== resendCode(job)) {
    const reason = code === null ? [] : ['This code does not fit what would be sent again now.'];
    printLines(io.stderr, [...reason, 'Nothing was sent.', ...resumeLines(job)]);
    return EXIT_FAILED;
  }
  const result = await resumeJob(services.database, LOCAL_PRINCIPAL, job.id, job.resend);
  if (result.status === 'refused') {
    return printProblem(io, result.refusal.message);
  }
  const line = canResume ? 'It goes on from what was already answered.' : 'It is already going on.';
  printLines(io.stdout, [line, ...followAdvice(job.projectId)]);
  return EXIT_OK;
}
