// The services that `npm run on` starts in Docker. To add one, add an entry to the list.
export interface LocalService {
  name: string;
  // The folder of its docker-compose.yml, from the root of the repository.
  folder: string;
  // Null when it needs no file and nobody signs in to it.
  secrets: ServiceSecrets | null;
  // What `docker compose` starts it with.
  upArguments: string[];
  // Where it answers once it is ready, and what to ask there; see answers.ts.
  address: string;
  speaks: 'http' | 'postgresql';
}

export interface ServiceSecrets {
  // A file the service cannot start without. It holds passwords, so it is never made or changed
  // here, and only sign-in.ts reads the two values named below.
  neededFile: string;
  // One or two whole sentences.
  howToGetFile: string;
  // The names, in that file, of what the user signs in with.
  signIn: { emailName: string; passwordName: string };
}

// Where infra/postgres/docker-compose.yml puts the server. Its password is no secret: only this
// computer can reach the server, and the password is the same for everybody.
const POSTGRES_ADDRESS = '127.0.0.1:5433';
export const LOCAL_DATABASE_URL = `postgresql://briefrender:local-password@${POSTGRES_ADDRESS}/briefrender`;

export const POSTGRES: LocalService = {
  name: 'PostgreSQL',
  folder: 'infra/postgres',
  secrets: null,
  // --wait: until the server's own health check passes.
  upArguments: ['up', '-d', '--wait'],
  address: POSTGRES_ADDRESS,
  speaks: 'postgresql',
};

export const LOCAL_SERVICES: LocalService[] = [
  {
    name: 'Langfuse',
    folder: 'infra/langfuse',
    secrets: {
      neededFile: '.env',
      // The databases keep the passwords of their first start, so new files would lock the user out.
      howToGetFile:
        'If you set up Langfuse before in another folder, copy infra/langfuse/.env and infra/langfuse/.env.cli from there. Only if you never did, make new ones: node infra/langfuse/make-env.ts (see docs/tracing-with-langfuse.md).',
      signIn: { emailName: 'LANGFUSE_INIT_USER_EMAIL', passwordName: 'LANGFUSE_INIT_USER_PASSWORD' },
    },
    upArguments: ['up', '-d'],
    address: 'http://localhost:3000',
    speaks: 'http',
  },
  POSTGRES,
];
