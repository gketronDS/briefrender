// The services that `npm run local` starts in Docker. To add one, add an entry to the list.
export interface LocalService {
  name: string;
  // The folder of its docker-compose.yml, from the root of the repository.
  folder: string;
  // A file it cannot start without. Only looked for: it holds passwords, so it is never read,
  // made or changed here.
  neededFile: string;
  howToMakeFile: string;
  // Where it answers once it is ready.
  address: string;
}

export const LOCAL_SERVICES: LocalService[] = [
  {
    name: 'Langfuse',
    folder: 'infra/langfuse',
    neededFile: '.env',
    howToMakeFile: 'node infra/langfuse/make-env.ts (once; see docs/tracing-with-langfuse.md)',
    address: 'http://localhost:3000',
  },
];
