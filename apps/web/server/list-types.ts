// What the server and the page "Your videos" say to each other. Both import this file, and it
// imports nothing that runs, so the browser never loads it.
import type { Refusal } from '../../script-editor/script-types.ts';
import type { ProjectSummary } from './project-store.ts';

export type ProjectListReply = { ok: true; projects: ProjectSummary[] } | Refusal;
