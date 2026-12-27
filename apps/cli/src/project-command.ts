// The `project` commands: they save job folders in a database and open them again. This file
// reads the arguments and prints; the work is in project-create.ts and project-open.ts,
// which a server can call too. cli.ts loads this file only for `project`, because it brings the
// database driver with it.
import { quoted } from '../../../packages/contracts/src/printable-text.ts';
import { LOCAL_PRINCIPAL } from '../../../packages/server/src/ports.ts';
import type { ProjectServices } from '../../../packages/server/src/projects/project-services.ts';
import type { CliIo } from './cli.ts';
import { PROJECT_USAGE_LINES, parseProjectArguments } from './project-arguments.ts';
import type { ProjectArguments } from './project-arguments.ts';
import { createFromFolder } from './project-create.ts';
import { openIntoFolder } from './project-open.ts';
import { EXIT_FAILED, EXIT_OK, notKeptLines, originalAdvice, printFailure, printLines, printUnsaved } from './project-output.ts';
import { connectProjects, migrateProjects, readProjectSettings } from './project-services.ts';
import type { ConnectOptions, ProjectSettings } from './project-services.ts';

const EXIT_USAGE = 2;

type ArgumentsOf<Command> = Extract<ProjectArguments, { command: Command }>;

// argv is what follows 'project'. Only the two settings are read from `env`.
export async function runProjectCommand(argv: string[], io: CliIo, env: Record<string, string | undefined>, options: ConnectOptions = {}): Promise<number> {
  const args = parseProjectArguments(argv);
  if (args === null) {
    return printUsage(io);
  }
  const settings = readProjectSettings(env);
  if (args.command === 'migrate') {
    return runMigrate(io, settings);
  }
  const connected = await connectProjects(settings, options);
  if (connected.status === 'refused') {
    printFailure(io, connected);
    if (args.command === 'create' || args.command === 'save') {
      // Not "not saved": an earlier save may be one that is not known yet.
      printLines(io.stderr, ['This command saved nothing and changed nothing in your folder.']);
    }
    return EXIT_FAILED;
  }
  try {
    return await runConnected(args, io, connected.services);
  } finally {
    await connected.close();
  }
}

function printUsage(io: CliIo): number {
  printLines(io.stderr, PROJECT_USAGE_LINES.map((line, index) => (index === 0 ? line : line.replace('Usage: ', '       '))));
  return EXIT_USAGE;
}

function runConnected(args: Exclude<ProjectArguments, { command: 'migrate' }>, io: CliIo, services: ProjectServices): Promise<number> {
  switch (args.command) {
    case 'create':
      return runCreate(args, io, services);
    case 'open':
      return runOpen(args, io, services);
    default:
      return Promise.resolve(printUsage(io));
  }
}

async function runMigrate(io: CliIo, settings: ProjectSettings): Promise<number> {
  const result = await migrateProjects(settings);
  if (result.status === 'refused') {
    return printFailure(io, result);
  }
  const { applied } = result;
  printLines(io.stdout, applied.length === 0 ? ['The database already has all of its tables.'] : applied.map((name) => `Applied ${name}`));
  return EXIT_OK;
}

async function runCreate(args: ArgumentsOf<'create'>, io: CliIo, services: ProjectServices): Promise<number> {
  const { folder } = args;
  const result = await createFromFolder(services, LOCAL_PRINCIPAL, args);
  if (result.status !== 'created') {
    return printUnsaved(io, result);
  }
  const { version, alreadyAtVersion, notKept, linkProblem } = result;
  const made = alreadyAtVersion === null
    ? `Created project ${version.projectId}.`
    : `This project already exists and is now at version ${alreadyAtVersion}: ${version.projectId}.`;
  printLines(io.stdout, [`${made} ${folder} is saved as its version ${version.versionNumber}.`, ...notKeptLines(notKept, folder)]);
  printLines(io.stderr, linkProblem === null ? [] : [linkProblem]);
  return EXIT_OK;
}

async function runOpen(args: ArgumentsOf<'open'>, io: CliIo, services: ProjectServices): Promise<number> {
  const result = await openIntoFolder(services, LOCAL_PRINCIPAL, args);
  if (result.status === 'refused') {
    return printFailure(io, result);
  }
  const { name, version, headVersion, original } = result;
  printLines(io.stdout, [
    `Opened version ${version.versionNumber} of ${quoted(name)} into ${args.folder}`,
    ...(headVersion > version.versionNumber ? [`The newest version is ${headVersion}.`] : []),
    ...(original === 'not_kept' ? [originalAdvice(args.folder)] : []),
  ]);
  return EXIT_OK;
}
