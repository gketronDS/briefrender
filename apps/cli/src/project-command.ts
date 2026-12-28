// The `project` commands: they save job folders in a database and open them again. This file
// reads the arguments and prints; the work is in project-create.ts, project-open.ts,
// project-save.ts and project-status.ts, which a server can call too. cli.ts loads this file only
// for `project`, because it brings the database driver with it. See docs/saved-projects.md.
import { LONG_TEXT, quoted } from '../../../packages/contracts/src/printable-text.ts';
import { LOCAL_PRINCIPAL } from '../../../packages/server/src/ports.ts';
import type { ProjectServices } from '../../../packages/server/src/projects/project-services.ts';
import type { CliIo } from './cli.ts';
import { PROJECT_USAGE_LINES, parseProjectArguments } from './project-arguments.ts';
import type { ProjectArguments } from './project-arguments.ts';
import { createFromFolder } from './project-create.ts';
import { readProjectLink } from './project-link.ts';
import { listLines, versionLines } from './project-list.ts';
import { openIntoFolder } from './project-open.ts';
import { addOriginal } from './project-original.ts';
import { earlierSaveLine, earlierVoiceLine, EXIT_FAILED, EXIT_OK, messageOf, missingLines, notKeptLines, originalAdvice, otherDeckLine, printFailure, printLeftLock, printLines, printNothingNow, printUnsaved, reasonOf, storedAgainLines } from './project-output.ts';
import { refusalForError, refused } from './project-refusal.ts';
import { saveFolder } from './project-save.ts';
import { connectProjects, migrateProjects, readProjectSettings } from './project-services.ts';
import type { ConnectOptions, ProjectSettings } from './project-services.ts';
import { hadVoiceToSave, newestCopyLines, olderClipLines, printKeptVoice, voiceStateLines, voiceStoredAgain } from './project-voice-output.ts';
import { folderState } from './project-status.ts';
import type { FolderState } from './project-status.ts';

const EXIT_USAGE = 2;

type ArgumentsOf<Command> = Extract<ProjectArguments, { command: Command }>;

// argv is what follows 'project'. Only the two settings are read from `env`.
export async function runProjectCommand(argv: string[], io: CliIo, env: Record<string, string | undefined>, testOptions: ConnectOptions = {}): Promise<number> {
  const args = parseProjectArguments(argv);
  if (args === null) {
    return printUsage(io);
  }
  const settings = readProjectSettings(env);
  const options: ConnectOptions = { sayWaiting: () => printLines(io.stderr, ['Waiting for the database ...']), ...testOptions };
  if (args.command === 'migrate') {
    return runMigrate(io, settings, options);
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
    case 'save':
      return runSave(args, io, services);
    case 'status':
      return runStatus(args, io, services);
    case 'list':
      return runList(args, io, services);
  }
}

async function runMigrate(io: CliIo, settings: ProjectSettings, options: ConnectOptions): Promise<number> {
  const result = await migrateProjects(settings, options);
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
  printLeftLock(io, result);
  if (result.status !== 'created') {
    return printNothingNow(io, result);
  }
  const { version, alreadyAtVersion, storedAgain, voice, notKept, linkProblem } = result;
  const made = alreadyAtVersion === null
    ? `Created project ${version.projectId}.`
    : `This project already exists and is now at version ${alreadyAtVersion}: ${version.projectId}.`;
  printLines(io.stdout, [`${made} ${folder} is saved as its version ${version.versionNumber}.`]);
  printLines(io.stderr, linkProblem === null ? [] : [linkProblem]);
  const voiceIsKept = printKeptVoice(io, { voice, recoveredTrack: null, folder, projectId: version.projectId });
  printLines(io.stdout, [...storedAgainLines([...storedAgain, ...voiceStoredAgain(voice)]), ...notKeptLines(notKept, folder)]);
  return voiceIsKept ? EXIT_OK : EXIT_FAILED;
}

async function runOpen(args: ArgumentsOf<'open'>, io: CliIo, services: ProjectServices): Promise<number> {
  const result = await openIntoFolder(services, LOCAL_PRINCIPAL, args);
  if (result.status === 'refused') {
    return printFailure(io, result);
  }
  const { name, version, headVersion, original, originalName, trackNumber, otherPaidFiles, newestCopies } = result;
  printLines(io.stdout, [
    `Opened version ${version.versionNumber} of ${quoted(name)} into ${args.folder}`,
    ...(originalName === null ? [] : [`The original PowerPoint file is in it as ${quoted(originalName, LONG_TEXT)}.`]),
    ...(trackNumber === null ? [] : [`Its voice is in it too: track ${trackNumber}.`]),
    ...(otherPaidFiles === 0 ? [] : [`Files of other paid voice clips in it: ${otherPaidFiles}.`]),
    ...newestCopyLines(newestCopies),
    ...(headVersion > version.versionNumber ? [`The newest version is ${headVersion}.`] : []),
    ...(original === 'not_kept' ? [originalAdvice(args.folder)] : []),
  ]);
  return EXIT_OK;
}

async function runSave({ folder, originalPath }: ArgumentsOf<'save'>, io: CliIo, services: ProjectServices): Promise<number> {
  const result = await saveFolder(services, LOCAL_PRINCIPAL, folder);
  printLeftLock(io, result);
  if (result.status === 'refused' || result.status === 'unknown') {
    printUnsaved(io, result);
    if (result.status === 'refused' && result.refusal.code === 'stale_version') {
      await printWayForward(io, folder);
    }
    printLines(io.stderr, originalPath === null ? [] : ['The original was not added either.']);
    return EXIT_FAILED;
  }
  const { voice, recoveredTrack, projectId } = result;
  if (result.status === 'saved') {
    const { otherDeckIn } = result;
    printLines(io.stdout, [`Saved as version ${result.versionNumber}.`, ...(otherDeckIn === null ? [] : [otherDeckLine(otherDeckIn)])]);
    printLines(io.stderr, result.linkProblem === null ? [] : [result.linkProblem]);
  } else {
    const unchanged = hadVoiceToSave(voice) || recoveredTrack !== null
      ? `The deck and the plan are the same as in version ${result.versionNumber}, so there is no new version.`
      : `Nothing has changed since version ${result.versionNumber}, so there is nothing to save.`;
    printLines(io.stdout, [unchanged, ...newerLines(result)]);
  }
  const voiceIsKept = printKeptVoice(io, { voice, recoveredTrack, folder, projectId });
  printLines(io.stdout, storedAgainLines([...result.storedAgain, ...voiceStoredAgain(voice)]));
  const originalExitCode = originalPath === null ? EXIT_OK : await runAddOriginal(folder, originalPath, io, services);
  const wasAdded = originalPath !== null && originalExitCode === EXIT_OK;
  printLines(io.stdout, notKeptLines(wasAdded ? { ...result.notKept, original: 'kept' } : result.notKept, folder));
  return voiceIsKept ? originalExitCode : EXIT_FAILED;
}

async function runAddOriginal(folder: string, originalPath: string, io: CliIo, services: ProjectServices): Promise<number> {
  const result = await addOriginal(services, LOCAL_PRINCIPAL, { folder, originalPath });
  if (result.status === 'kept') {
    printLines(io.stdout, [`The original ${quoted(result.fileName)} is kept with the project.`]);
    return EXIT_OK;
  }
  const isRefusal = result.status === 'refused' && result.refusal.code !== 'database_unavailable';
  const line = isRefusal ? `The original was not added: ${reasonOf(result)}` : `About the original: ${messageOf(result)}`;
  printLines(io.stderr, [line]);
  return EXIT_FAILED;
}

async function printWayForward(io: CliIo, folder: string): Promise<void> {
  const found = await readProjectLink(folder);
  const projectId = found.status === 'linked' ? found.link.projectId : '<project-id>';
  const command = `npm run cli -- project open ${projectId} --out <new folder>`;
  printLines(io.stderr, [`Your folder is unchanged. To go on, open the project into a new folder and make your change there: ${command}`]);
}

function newerLines(state: { versionNumber: number; headVersion: number }): string[] {
  return state.headVersion > state.versionNumber ? [`The project has a newer version: ${state.headVersion}.`] : [];
}

async function runStatus({ folder }: ArgumentsOf<'status'>, io: CliIo, services: ProjectServices): Promise<number> {
  const result = await folderState(services, LOCAL_PRINCIPAL, folder);
  if (result.status !== 'known') {
    printLines(io.stderr, result.recoveredVersion === null ? [] : [earlierSaveLine(result.recoveredVersion)]);
    printLines(io.stderr, result.recoveredTrack === null ? [] : [earlierVoiceLine(result.recoveredTrack)]);
    return printFailure(io, result);
  }
  const { state } = result;
  const version = `version ${state.versionNumber} of ${quoted(state.projectName)} (${state.projectId})`;
  const unsaved = unsavedParts(state);
  const { inFolder, elsewhere } = state.missingFiles;
  const saved = inFolder.length + elsewhere.length === 0 ? 'Saved' : 'Saved, but not all of its files';
  const answer = unsaved === null ? `${saved}: ${folder} is ${version}.` : `Not saved: ${unsaved} changed since ${version}.`;
  printLines(io.stdout, [
    answer,
    ...(state.hasOtherDeck ? [otherDeckLine(state.projectName)] : []),
    ...(state.voiceProblem === null ? [] : [`The voice cannot be kept as it is: ${reasonOf(state.voiceProblem)}`]),
    ...voiceStateLines(state.voice),
    ...olderClipLines(state.voice.olderClips),
    ...missingLines(state.missingFiles, folder),
    ...newerLines(state),
    ...notKeptLines(state.notKept, folder),
  ]);
  return EXIT_OK;
}

// What differs from the saved project, with its verb; null when everything is saved.
function unsavedParts({ changed, voice }: FolderState): string | null {
  const voiceHasChanged = voice.status === 'changed' || voice.status === 'unusable';
  // A new voice brings its clips with it, so they are named only without one.
  const hasOnlyNewClips = voice.newClips.length > 0 && !voiceHasChanged;
  const parts = [...changed, ...(voiceHasChanged ? ['the voice'] : []), ...(hasOnlyNewClips ? ['the paid voice clips'] : [])];
  if (parts.length === 0) {
    return null;
  }
  const verb = parts.length > 1 || hasOnlyNewClips ? 'have' : 'has';
  return `${new Intl.ListFormat('en-GB').format(parts)} ${verb}`;
}

async function runList({ projectId }: ArgumentsOf<'list'>, io: CliIo, services: ProjectServices): Promise<number> {
  try {
    const lines = projectId === null ? await listLines(services, LOCAL_PRINCIPAL) : await versionLines(services, LOCAL_PRINCIPAL, projectId);
    if (lines === null) {
      return printFailure(io, refused('project_not_found', 'There is no saved project with this id.'));
    }
    printLines(io.stdout, lines);
    return EXIT_OK;
  } catch (error) {
    return printFailure(io, refusalForError(error));
  }
}
