// Runs a `project` command against the database of a test, and gives what a person would see.
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { runProjectCommand } from '../project-command.ts';
import type { ConnectOptions } from '../project-services.ts';
import type { SavedJob } from './project-fixture.ts';

export interface ProjectRun {
  exitCode: number;
  stdout: string;
  stderr: string;
}

// `argv` is what follows 'project'. What changes from run to run is replaced by a word.
export async function runProject(job: SavedJob, argv: string[], options?: ConnectOptions): Promise<ProjectRun> {
  let stdout = '';
  let stderr = '';
  const io = { stdout: { write: (text: string) => (stdout += text) }, stderr: { write: (text: string) => (stderr += text) } };
  const settings = { BRIEFRENDER_DATABASE_URL: job.url, BRIEFRENDER_OBJECTS_FOLDER: join(job.scratch, 'store') };
  const exitCode = await runProjectCommand(argv, io, settings, options);
  assert.doesNotMatch(stdout + stderr, /postgresql:|briefrender_test|\/store/);
  const readable = (text: string) => text.replaceAll(job.folder, 'JOB').replaceAll(/[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}/g, 'ID');
  return { exitCode, stdout: readable(stdout), stderr: readable(stderr) };
}
