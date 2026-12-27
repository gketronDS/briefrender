// The services that `npm run on` starts in Docker. To add one, add an entry to the list.
export interface LocalService {
  name: string;
  // The folder of its docker-compose.yml, from the root of the repository.
  folder: string;
  // A file it cannot start without. It holds passwords, so it is never made or changed here, and
  // only sign-in.ts reads the two values named below.
  neededFile: string;
  howToMakeFile: string;
  // Where it answers once it is ready.
  address: string;
  // The names, in that file, of what the user signs in with.
  signIn: { emailName: string; passwordName: string };
}

export const LOCAL_SERVICES: LocalService[] = [
  {
    name: 'Langfuse',
    folder: 'infra/langfuse',
    neededFile: '.env',
    howToMakeFile: 'node infra/langfuse/make-env.ts (once; see docs/tracing-with-langfuse.md)',
    address: 'http://localhost:3000',
    signIn: { emailName: 'LANGFUSE_INIT_USER_EMAIL', passwordName: 'LANGFUSE_INIT_USER_PASSWORD' },
  },
];
