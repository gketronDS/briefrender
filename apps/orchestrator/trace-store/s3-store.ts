// Trace files in S3-style storage: AWS or any provider that speaks the same protocol, such as
// Cloudflare R2 or MinIO.
//
// The library is Amazon's own and is loaded at the first request. It finds the sign-in by
// itself, in the places its command-line tool uses, so short-lived sign-ins work and no key
// passes through this program's settings.
import { addAbortSignal } from 'node:stream';
import type { Readable } from 'node:stream';
import type { S3Client } from '@aws-sdk/client-s3';
import { TraceStoreError, readAtMost, requireTraceFileName } from './trace-store.ts';
import type { TraceFileContent, TraceStore } from './trace-store.ts';

export interface S3Location {
  bucket: string;
  // Ends with a slash. Nothing outside it is listed, read or written.
  prefix: string;
}

export interface S3Settings {
  // Undefined: the region of the person's own AWS settings.
  region: string | undefined;
  // Undefined: AWS itself.
  endpoint: string | undefined;
  // Puts the bucket's name into the path of the address, not in front of its host name.
  pathStyle: boolean;
}

// One request with its repeats, and the reading of its answer.
const REQUEST_LIMIT_MS = 60_000;
const CONNECT_LIMIT_MS = 5_000;
// A million files. A store that still says there is more is not listed any further.
const MAX_LIST_PAGES = 1_000;

// The library's names for a sign-in it did not find or could not renew, and the storage's
// names for one it no longer accepts.
const SIGNED_OUT_NAMES: readonly string[] = [
  'CredentialsProviderError',
  'TokenProviderError',
  'ExpiredToken',
  'ExpiredTokenException',
  'TokenRefreshRequired',
  'InvalidToken',
  'InvalidAccessKeyId',
  'SignatureDoesNotMatch',
  'UnrecognizedClientException',
];

const WRONG_REGION_NAMES: readonly string[] = ['PermanentRedirect', 'AuthorizationHeaderMalformed', 'IllegalLocationConstraintException'];

function errorName(error: unknown): string {
  return error instanceof Error ? error.name : '';
}

function httpStatus(error: unknown): number | undefined {
  const metadata = error instanceof Error && '$metadata' in error ? error.$metadata : undefined;
  const status = typeof metadata === 'object' && metadata !== null && 'httpStatusCode' in metadata ? metadata.httpStatusCode : undefined;
  return typeof status === 'number' ? status : undefined;
}

// The library's own message is never shown: it can quote the account or the storage's answer.
function describeFailure(error: unknown, address: string): TraceStoreError {
  if (error instanceof TraceStoreError) {
    return error;
  }
  const name = errorName(error);
  const status = httpStatus(error);
  if (SIGNED_OUT_NAMES.includes(name)) {
    return new TraceStoreError('signed-out', `The sign-in for the trace storage ${address} is missing or has expired; sign in again.`);
  }
  if (WRONG_REGION_NAMES.includes(name)) {
    return new TraceStoreError('unavailable', `The trace storage ${address} is in another region; set BRIEFRENDER_TRACE_STORE_REGION to the right one.`);
  }
  if (status === 401 || status === 403) {
    return new TraceStoreError('unavailable', `The trace storage ${address} does not allow this sign-in to do that (HTTP ${status}).`);
  }
  if (status !== undefined && status >= 300) {
    return new TraceStoreError('unavailable', `The trace storage ${address} refused the request (HTTP ${status}).`);
  }
  return new TraceStoreError('unavailable', `The trace storage ${address} could not be reached.`);
}

async function createClient(settings: S3Settings): Promise<S3Client> {
  const { S3Client } = await import('@aws-sdk/client-s3');
  const { defaultProvider } = await import('@aws-sdk/credential-provider-node');
  const client = new S3Client({
    ...(settings.region === undefined ? {} : { region: settings.region }),
    ...(settings.endpoint === undefined ? {} : { endpoint: settings.endpoint }),
    // AWS settings can name a server too, in a variable or in a profile's `endpoint_url`. The files
    // would then go to another place than the one the person is told.
    ignoreConfiguredEndpointUrls: true,
    forcePathStyle: settings.pathStyle,
    // Other providers do not all know the extra checksums the library adds by default.
    requestChecksumCalculation: 'WHEN_REQUIRED',
    responseChecksumValidation: 'WHEN_REQUIRED',
    requestHandler: { connectionTimeout: CONNECT_LIMIT_MS },
    // The library's default sign-in search, except that it keeps a sign-in file in memory for
    // as long as the process lives. A collector that waits for a new sign-in must read it again.
    credentialDefaultProvider: (options) => defaultProvider({ ...options, ignoreCache: true }),
  });
  try {
    await client.config.region();
  } catch {
    throw new TraceStoreError('setup', 'No region is set for the trace storage; set BRIEFRENDER_TRACE_STORE_REGION (many providers other than AWS use "auto" or "us-east-1").');
  }
  return client;
}

// Names are asked for in their percent-encoded form, because a name may hold characters that
// cannot stand in the XML answer. Not every provider does so; the answer says whether it did.
function decodedKey(key: string, encoding: string | undefined): string {
  if (encoding !== 'url') {
    return key;
  }
  try {
    return decodeURIComponent(key.replaceAll('+', ' '));
  } catch {
    return key;
  }
}

export function createS3Store(location: S3Location, settings: S3Settings): TraceStore {
  const { bucket, prefix } = location;
  // The same bucket name at another provider is another store.
  const address = `s3://${bucket}/${prefix} at ${settings.endpoint ?? 'AWS'}`;
  let currentClient: Promise<S3Client> | undefined;

  // Runs one request and turns every failure into one plain sentence.
  async function request<Result>(send: (client: S3Client, timeLimit: AbortSignal) => Promise<Result>): Promise<Result> {
    currentClient ??= createClient(settings);
    try {
      return await send(await currentClient, AbortSignal.timeout(REQUEST_LIMIT_MS));
    } catch (error) {
      // A client remembers its sign-in, so the next request starts with a new one.
      currentClient = undefined;
      throw describeFailure(error, address);
    }
  }

  async function listPage(continuationToken: string | undefined) {
    const { ListObjectsV2Command } = await import('@aws-sdk/client-s3');
    const command = new ListObjectsV2Command({
      Bucket: bucket,
      Prefix: prefix,
      // Leaves out whatever is in folders further down.
      Delimiter: '/',
      EncodingType: 'url',
      ContinuationToken: continuationToken,
    });
    return request((client, abortSignal) => client.send(command, { abortSignal }));
  }

  return {
    address,

    // Making the client finds out whether a region is known.
    async checkSetup() {
      await createClient(settings);
    },

    async put(name, bytes) {
      requireTraceFileName(name);
      const { PutObjectCommand } = await import('@aws-sdk/client-s3');
      const command = new PutObjectCommand({ Bucket: bucket, Key: prefix + name, Body: bytes, ContentType: 'application/json' });
      await request((client, abortSignal) => client.send(command, { abortSignal }));
    },

    async list() {
      const names = new Set<string>();
      let continuationToken: string | undefined;
      for (let page = 0; page < MAX_LIST_PAGES; page += 1) {
        const answer = await listPage(continuationToken);
        const keys = (answer.Contents ?? []).map((object) => decodedKey(object.Key ?? '', answer.EncodingType));
        const inside = keys.filter((key) => key.startsWith(prefix) && key !== prefix);
        inside.forEach((key) => names.add(key.slice(prefix.length)));
        if (answer.IsTruncated !== true) {
          return [...names];
        }
        const isStuck = answer.NextContinuationToken === undefined || answer.NextContinuationToken === continuationToken;
        if (isStuck) {
          break;
        }
        continuationToken = answer.NextContinuationToken;
      }
      throw new TraceStoreError('unavailable', `The trace storage ${address} did not give a complete list of its files.`);
    },

    async get(name, maxBytes): Promise<TraceFileContent> {
      requireTraceFileName(name);
      const { GetObjectCommand } = await import('@aws-sdk/client-s3');
      const command = new GetObjectCommand({ Bucket: bucket, Key: prefix + name });
      return request(async (client, abortSignal) => {
        try {
          const answer = await client.send(command, { abortSignal });
          // In Node the body is always a Node stream.
          const body = addAbortSignal(abortSignal, answer.Body as Readable);
          const bytes = await readAtMost(body, maxBytes);
          return bytes === 'too-large' ? { kind: 'too-large' } : { kind: 'bytes', bytes };
        } catch (error) {
          if (errorName(error) === 'NoSuchKey') {
            return { kind: 'missing' };
          }
          throw error;
        }
      });
    },
  };
}
