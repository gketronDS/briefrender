// A small S3-style server on this machine for tests: it lists in pages, puts and gets, knows
// path-style addresses only, and can refuse a sign-in.
import { createServer } from 'node:http';
import type { IncomingMessage, ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { TestContext } from 'node:test';

export interface FakeS3 {
  endpoint: string;
  // By bucket and key, such as 'bucket/prefix/name'.
  objects: Map<string, Buffer>;
  // 'GET /bucket?…', in order.
  requests: string[];
  // Key ids whose sign-in the server calls expired.
  expiredKeyIds: Set<string>;
  // Answers every request with this error instead, when set.
  failure: { status: number; code: string } | null;
}

const xmlHeader = '<?xml version="1.0" encoding="UTF-8"?>';

function sendError(response: ServerResponse, status: number, code: string): void {
  response.writeHead(status, { 'content-type': 'application/xml' });
  response.end(`${xmlHeader}<Error><Code>${code}</Code><Message>private detail</Message></Error>`);
}

function listAnswer(objects: FakeS3['objects'], bucket: string, query: URLSearchParams): string {
  const prefix = query.get('prefix') ?? '';
  const pageSize = 1000;
  const start = Number(query.get('continuation-token') ?? '0');
  const allKeys = [...objects.keys()].filter((path) => path.startsWith(`${bucket}/`)).map((path) => path.slice(bucket.length + 1));
  const isDirectlyInside = (key: string) => key.startsWith(prefix) && !(query.get('delimiter') === '/' && key.slice(prefix.length).includes('/'));
  const keys = allKeys.filter(isDirectlyInside).sort();
  const page = keys.slice(start, start + pageSize);
  const isTruncated = start + pageSize < keys.length;
  // As S3 does: names are percent-encoded only when that was asked for.
  const isEncoded = query.get('encoding-type') === 'url';
  const shownKey = (key: string) => (isEncoded ? encodeURIComponent(key).replaceAll('%2F', '/') : key.replaceAll('&', '&amp;').replaceAll('<', '&lt;'));
  const contents = page.map((key) => `<Contents><Key>${shownKey(key)}</Key></Contents>`).join('');
  const encoding = isEncoded ? '<EncodingType>url</EncodingType>' : '';
  const next = isTruncated ? `<NextContinuationToken>${start + pageSize}</NextContinuationToken>` : '';
  return `${xmlHeader}<ListBucketResult>${encoding}<IsTruncated>${isTruncated}</IsTruncated>${next}${contents}</ListBucketResult>`;
}

async function readBody(request: IncomingMessage): Promise<Buffer> {
  return Buffer.concat(await request.toArray());
}

export async function startFakeS3(t: TestContext): Promise<FakeS3> {
  const fake: FakeS3 = { endpoint: '', objects: new Map(), requests: [], expiredKeyIds: new Set(), failure: null };

  async function answer(request: IncomingMessage, response: ServerResponse): Promise<void> {
    const url = new URL(request.url ?? '/', fake.endpoint);
    fake.requests.push(`${request.method} ${request.url}`);
    const body = await readBody(request);
    const keyId = /Credential=([^/]+)\//.exec(request.headers.authorization ?? '')?.[1] ?? '';
    if (fake.failure !== null) {
      return sendError(response, fake.failure.status, fake.failure.code);
    }
    if (fake.expiredKeyIds.has(keyId)) {
      return sendError(response, 400, 'ExpiredToken');
    }
    const path = decodeURIComponent(url.pathname.slice(1));
    if (request.method === 'PUT') {
      fake.objects.set(path, body);
      response.end();
      return;
    }
    if (url.searchParams.get('list-type') === '2') {
      response.writeHead(200, { 'content-type': 'application/xml' });
      response.end(listAnswer(fake.objects, path.replace(/\/$/, ''), url.searchParams));
      return;
    }
    const object = fake.objects.get(path);
    if (object === undefined) {
      return sendError(response, 404, 'NoSuchKey');
    }
    response.end(object);
  }

  const server = createServer((request, response) => void answer(request, response));
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => {
    server.closeAllConnections();
    server.close();
  });
  fake.endpoint = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  return fake;
}
