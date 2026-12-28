// Fetches one public link that a user gave, on our server. The link is chosen by a stranger, so:
//
// - every name is looked up here, and if any of its addresses is not public the link is refused;
// - the connection then goes to the very address that was checked. A second lookup could be
//   answered differently, on purpose, which would get around the check;
// - a redirect is followed by this code and not by the library, so each step is checked again;
// - nothing of the user's or ours is sent: no cookies, no keys, no user name;
// - the size (counted after unpacking) and the time for all steps together are limited.
//
// What comes back is material to read. Nothing in it is run.
import { lookup } from 'node:dns/promises';
import { request as httpRequest } from 'node:http';
import type { IncomingHttpHeaders } from 'node:http';
import { request as httpsRequest } from 'node:https';
import { isIP } from 'node:net';
import { Readable } from 'node:stream';
import { createGunzip } from 'node:zlib';
import { IntakeError } from './intake-error.ts';
import { isPublicAddress } from './public-address.ts';
import { checkPublicUrl, hostOf, notPublic } from './public-url.ts';

export interface FetchedFile {
  // Where the last redirect led.
  url: string;
  bytes: Uint8Array;
  // In lower case with its parameters, such as 'text/html; charset=utf-8'; '' when not given.
  contentType: string;
}

export interface SiteReply {
  status: number;
  headers: IncomingHttpHeaders;
  body: Readable;
}

// The two steps that touch the network. Tests replace them; nothing else should.
export interface FetchSteps {
  addressesOf(host: string): Promise<string[]>;
  // Asks for `url` at `address`, and follows no redirect.
  send(url: URL, address: string, signal: AbortSignal): Promise<SiteReply>;
}

export interface SafeFetchOptions {
  // Ends the fetch early, for example when the user goes away.
  signal?: AbortSignal;
  maxBytes?: number;
  totalTimeMs?: number;
  steps?: FetchSteps;
}

export type SafeFetch = (url: URL, options?: SafeFetchOptions) => Promise<FetchedFile>;

const DEFAULT_MAX_BYTES = 50_000_000;
const DEFAULT_TOTAL_TIME_MS = 60_000;
const MAX_REDIRECTS = 5;
const REDIRECT_STATUSES: ReadonlySet<number> = new Set([301, 302, 303, 307, 308]);

// Markdown is not named here: some sites answer that with a text made for AI agents, with orders to
// them in it, in place of the page that a person sees.
const REQUEST_HEADERS = {
  'User-Agent': 'briefrender',
  Accept: 'text/html,application/pdf;q=0.9,*/*;q=0.5',
  'Accept-Encoding': 'gzip, identity',
};

const NETWORK_STEPS: FetchSteps = {
  async addressesOf(host) {
    const found = await lookup(host, { all: true });
    return found.map((entry) => entry.address);
  },
  send: sendToAddress,
};

export async function safeFetch(startUrl: URL, options: SafeFetchOptions = {}): Promise<FetchedFile> {
  const steps = options.steps ?? NETWORK_STEPS;
  const maxBytes = options.maxBytes ?? DEFAULT_MAX_BYTES;
  const timeLimit = AbortSignal.timeout(options.totalTimeMs ?? DEFAULT_TOTAL_TIME_MS);
  const signal = options.signal === undefined ? timeLimit : AbortSignal.any([options.signal, timeLimit]);

  try {
    let url = startUrl;
    for (let redirects = 0; redirects <= MAX_REDIRECTS; redirects += 1) {
      const address = await publicAddressOf(url, steps, signal);
      const reply = await orAborted(steps.send(url, address, signal), signal);
      if (REDIRECT_STATUSES.has(reply.status) && reply.headers.location !== undefined) {
        reply.body.destroy();
        url = redirectTarget(url, reply.headers.location);
        continue;
      }
      if (reply.status !== 200) {
        reply.body.destroy();
        throw refusalForStatus(reply.status);
      }
      const bytes = await readBody(reply, maxBytes, signal);
      return { url: url.href, bytes, contentType: (reply.headers['content-type'] ?? '').toLowerCase() };
    }
    throw new IntakeError('too_many_redirects', 'That link keeps sending us on to other addresses, so it could not be opened.');
  } catch (error) {
    // Ending a request makes other errors appear on the way, so the reason for it comes first.
    if (options.signal?.aborted) {
      throw new IntakeError('stopped', 'Opening the link was stopped.');
    }
    if (timeLimit.aborted) {
      throw new IntakeError('took_too_long', 'The site took too long to answer. Try again later, or download the file and drop it here.');
    }
    if (error instanceof IntakeError) {
      throw error;
    }
    throw new IntakeError('network_error', 'The site could not be reached. Check the link, or download the file and drop it here.', { cause: error });
  }
}

async function publicAddressOf(url: URL, steps: FetchSteps, signal: AbortSignal): Promise<string> {
  checkPublicUrl(url);
  const host = hostOf(url);
  if (isIP(host) !== 0) {
    return host;
  }
  let addresses: string[];
  try {
    addresses = await orAborted(steps.addressesOf(host), signal);
  } catch (error) {
    throw new IntakeError('host_not_found', 'No site was found at that address. Check the link for a typing mistake.', { cause: error });
  }
  const [first] = addresses;
  // One private address among public ones is no ordinary site.
  if (first === undefined || !addresses.every(isPublicAddress)) {
    throw notPublic();
  }
  return first;
}

function redirectTarget(from: URL, location: string): URL {
  try {
    const target = new URL(location, from);
    // Only a browser uses the part after '#'.
    target.hash = '';
    return target;
  } catch {
    throw new IntakeError('unreadable_reply', 'The site sent us on to an address that cannot be read.');
  }
}

function refusalForStatus(status: number): IntakeError {
  if (status === 404 || status === 410) {
    return new IntakeError('not_found', 'There is nothing at that link, or it is private. Check that it opens in a browser window where you are not signed in.');
  }
  if (status === 429) {
    return new IntakeError('refused_by_site', 'The site says it has had too many requests. Try again in a few minutes.');
  }
  if (status >= 500) {
    return new IntakeError('site_unavailable', `The site has a problem of its own (it answered ${status}). Try again later.`);
  }
  return new IntakeError('refused_by_site', `The site did not let us read that link (it answered ${status}). Download the file and drop it here instead.`);
}

async function readBody(reply: SiteReply, maxBytes: number, signal: AbortSignal): Promise<Uint8Array> {
  const encoding = (reply.headers['content-encoding'] ?? 'identity').trim().toLowerCase();
  const isPacked = encoding === 'gzip' || encoding === 'x-gzip';
  if (!isPacked && encoding !== 'identity' && encoding !== '') {
    reply.body.destroy();
    throw new IntakeError('unreadable_reply', 'The site sent the page packed in a way that cannot be read. Download the file and drop it here instead.');
  }
  const content = isPacked ? unpacked(reply.body) : reply.body;
  try {
    return await orAborted(collected(content, maxBytes), signal);
  } catch (error) {
    if (error instanceof IntakeError || signal.aborted) {
      throw error;
    }
    throw new IntakeError('unreadable_reply', 'What the site sent is damaged or was cut off. Try again, or download the file and drop it here.', { cause: error });
  } finally {
    // Whatever the reason, nothing more is received or unpacked from here on.
    content.destroy();
    reply.body.destroy();
  }
}

function unpacked(body: Readable): Readable {
  const gunzip = createGunzip();
  // `pipe` hands on no error of the connection, and without it the reading would never end.
  body.on('error', (error) => gunzip.destroy(error));
  return body.pipe(gunzip);
}

// The size that a site declares is not trusted: the bytes are counted as they come.
async function collected(content: Readable, maxBytes: number): Promise<Uint8Array> {
  const chunks: Buffer[] = [];
  let totalBytes = 0;
  for await (const chunk of content as AsyncIterable<Buffer>) {
    totalBytes += chunk.length;
    if (totalBytes > maxBytes) {
      throw new IntakeError('too_large', `What is at that link is larger than ${Math.floor(maxBytes / 1_000_000)} MB, which is the most that can be read.`);
    }
    chunks.push(chunk);
  }
  return new Uint8Array(Buffer.concat(chunks));
}

// A step that does not listen to the signal, such as a name lookup, is no longer waited for.
async function orAborted<Result>(step: Promise<Result>, signal: AbortSignal): Promise<Result> {
  signal.throwIfAborted();
  let stopWaiting = (): void => {};
  const aborted = new Promise<never>((_resolve, reject) => {
    stopWaiting = () => reject(signal.reason);
    signal.addEventListener('abort', stopWaiting, { once: true });
  });
  try {
    return await Promise.race([step, aborted]);
  } finally {
    signal.removeEventListener('abort', stopWaiting);
  }
}

export function sendToAddress(url: URL, address: string, signal: AbortSignal): Promise<SiteReply> {
  const sendRequest = url.protocol === 'https:' ? httpsRequest : httpRequest;
  const family = isIP(address);
  return new Promise((resolve, reject) => {
    const request = sendRequest(url, {
      method: 'GET',
      headers: REQUEST_HEADERS,
      signal,
      // A connection of its own, never one kept from an earlier request to the same name.
      agent: false,
      // The name stays in the request and in the check of the site's certificate; only the
      // answer to "where is it" is the address that was checked.
      lookup: (_host, lookupOptions, answer) => {
        if (lookupOptions.all === true) {
          answer(null, [{ address, family }]);
        } else {
          answer(null, address, family);
        }
      },
    });
    request.on('response', (response) => resolve({ status: response.statusCode ?? 0, headers: response.headers, body: response }));
    // An offer to speak another protocol than the web's, which is never taken up.
    request.on('upgrade', (response, socket) => {
      socket.destroy();
      resolve({ status: response.statusCode ?? 0, headers: response.headers, body: Readable.from([]) });
    });
    request.on('error', reject);
    request.end();
  });
}
