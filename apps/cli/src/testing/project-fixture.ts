// A migrated database, services and one saved job folder, for tests of what happens to a folder
// after it was created.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { after, before, beforeEach } from 'node:test';
import { LOCAL_PRINCIPAL } from '../../../../packages/server/src/ports.ts';
import type { ProjectServices } from '../../../../packages/server/src/projects/project-services.ts';
import type { VersionRef } from '../../../../packages/server/src/projects/version-ref.ts';
import { createSampleProject } from '../../../../packages/server/src/testing/sample-project.ts';
import type { SampleProject } from '../../../../packages/server/src/testing/sample-project.ts';
import { createTestDatabase } from '../../../../packages/server/src/testing/test-database.ts';
import type { TestDatabase } from '../../../../packages/server/src/testing/test-database.ts';
import { createFromFolder } from '../project-create.ts';
import { openIntoFolder } from '../project-open.ts';
import { writePptxJob } from './project-jobs.ts';

export interface SavedJob {
  url: string;
  services: ProjectServices;
  // For anything a test writes; removed at the end.
  scratch: string;
  // Both are new for each test: a job folder, and the version 1 that was made from it.
  folder: string;
  originalPath: string;
  first: VersionRef;
}

// Call once at the top of a test file. The object is filled before each test.
export function useSavedJob(): SavedJob {
  const job = {} as SavedJob;
  let testDatabase: TestDatabase;
  let sample: SampleProject;
  before(async () => {
    testDatabase = await createTestDatabase({ migrated: true });
    sample = await createSampleProject(testDatabase.database);
    Object.assign(job, { url: testDatabase.url, services: sample.services, scratch: sample.folder });
  });
  after(async () => {
    await sample.remove();
    await testDatabase.drop();
  });
  beforeEach(async () => {
    job.folder = join(job.scratch, randomUUID());
    job.originalPath = await writePptxJob(job.folder);
    const created = await createFromFolder(job.services, LOCAL_PRINCIPAL, { folder: job.folder, name: null, originalPath: null });
    assert.ok(created.status === 'created', JSON.stringify(created));
    job.first = created.version;
  });
  return job;
}

// Another person's copy of the same project.
export async function openCopy(job: SavedJob): Promise<string> {
  const folder = join(job.scratch, randomUUID());
  const opened = await openIntoFolder(job.services, LOCAL_PRINCIPAL, { projectId: job.first.projectId, folder });
  assert.ok(opened.status === 'opened', JSON.stringify(opened));
  return folder;
}
