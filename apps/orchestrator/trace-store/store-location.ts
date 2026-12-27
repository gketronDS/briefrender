// Where the trace files are, as a person writes it: `path/to/folder` or `s3://bucket/prefix`.
import { createFolderStore } from './folder-store.ts';
import { createS3Store } from './s3-store.ts';
import type { S3Location, S3Settings } from './s3-store.ts';
import { TraceStoreError } from './trace-store.ts';
import type { TraceStore } from './trace-store.ts';

type Environment = Readonly<Record<string, string | undefined>>;

const S3_SCHEME = 's3://';
// Two letters or more, so that a Windows path such as C:/traces is a folder.
const OTHER_SCHEME = /^[a-z][a-z0-9+.-]+:\//i;
const BUCKET_NAME = /^[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]$/;
// Plain characters only, so that a folder name means the same in every tool.
const PREFIX_PART = /^[A-Za-z0-9._=-]{1,100}$/;
const MAX_PREFIX_PARTS = 8;
const REGION_NAME = /^[a-z0-9-]{1,40}$/;

function setupError(message: string): TraceStoreError {
  return new TraceStoreError('setup', message);
}

function parseS3Location(text: string): S3Location {
  const [bucket = '', ...rest] = text.slice(S3_SCHEME.length).split('/');
  const parts = rest.at(-1) === '' ? rest.slice(0, -1) : rest;
  const isPart = (part: string) => PREFIX_PART.test(part) && part !== '.' && part !== '..';
  const isPrefix = parts.length > 0 && parts.length <= MAX_PREFIX_PARTS && parts.every(isPart);
  if (!BUCKET_NAME.test(bucket) || !isPrefix) {
    throw setupError('The trace storage must be written as s3://bucket/folder, with a bucket name, a folder in it and no special characters.');
  }
  return { bucket, prefix: `${parts.join('/')}/` };
}

// Without a slash at the end, so that both spellings mean the same store.
function parseEndpoint(text: string): string {
  const url = URL.canParse(text) ? new URL(text) : null;
  const isHttp = url?.protocol === 'http:' || url?.protocol === 'https:';
  const isPlain = url !== null && url.username === '' && url.password === '' && url.search === '' && url.hash === '';
  if (!isHttp || !isPlain) {
    throw setupError('BRIEFRENDER_TRACE_STORE_ENDPOINT must be a plain http:// or https:// address with no user name, password, ? or # in it.');
  }
  const path = url.pathname === '/' ? '' : url.pathname;
  return `${url.origin}${path}`;
}

// The two AWS_ variables are the library's own and hold for every AWS tool. They are read here
// too, so that the store's address names the server that is really used.
function readS3Settings(env: Environment): S3Settings {
  const endpointText = env.BRIEFRENDER_TRACE_STORE_ENDPOINT || env.AWS_ENDPOINT_URL_S3 || env.AWS_ENDPOINT_URL;
  const region = env.BRIEFRENDER_TRACE_STORE_REGION || undefined;
  if (region !== undefined && !REGION_NAME.test(region)) {
    throw setupError('BRIEFRENDER_TRACE_STORE_REGION is not the name of a region, such as eu-central-1 or auto.');
  }
  return {
    region,
    endpoint: endpointText ? parseEndpoint(endpointText) : undefined,
    pathStyle: env.BRIEFRENDER_TRACE_STORE_PATH_STYLE === '1',
  };
}

// Opens nothing yet: the first request does. Throws a TraceStoreError of kind 'setup' for a
// place or a setting that cannot work.
export function openTraceStore(place: string, env: Environment): TraceStore {
  if (place.trim() === '') {
    throw setupError('The trace storage must be a folder or s3://bucket/folder.');
  }
  if (place.startsWith(S3_SCHEME)) {
    return createS3Store(parseS3Location(place), readS3Settings(env));
  }
  if (OTHER_SCHEME.test(place)) {
    throw setupError('The trace storage must be a folder or start with s3://; other kinds of address are not supported.');
  }
  return createFolderStore(place);
}
