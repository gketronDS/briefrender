// A small stand-in for a Langfuse server on this machine's loopback address. It keeps datasets
// and items the way the endpoints are described in @langfuse/core: an item is written over when
// its id is already there. Scores and spans are told apart as Langfuse's documentation says: a score
// by its id, its name and the day of its timestamp; a span by its ids and its start time. Nobody has
// compared it with a real server.
import { createServer } from 'node:http';
import type { IncomingMessage } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { CreateScoreRequest } from '@langfuse/core';

export interface ReceivedRequest {
  method: string;
  path: string;
  authorization: string | undefined;
  body: unknown;
}

export interface ReceivedSpan {
  traceId: string;
  spanId: string;
  name: string;
  parentSpanId?: string;
  startTimeUnixNano: string;
  attributes: { key: string; value: { stringValue?: string } }[];
}

interface TraceBody {
  resourceSpans: { scopeSpans: { spans: ReceivedSpan[] }[] }[];
}

export interface FakeLangfuse {
  baseUrl: string;
  received: ReceivedRequest[];
  datasets: Map<string, Record<string, unknown>>;
  items: Map<string, Record<string, unknown>>;
  scores: Map<string, CreateScoreRequest>;
  spans: Map<string, ReceivedSpan>;
  close(): Promise<void>;
}

export interface FakeAnswer {
  status: number;
  body?: string;
  headers?: Record<string, string>;
}

async function bodyOf(request: IncomingMessage): Promise<unknown> {
  const chunks: Buffer[] = [];
  for await (const chunk of request) {
    chunks.push(chunk as Buffer);
  }
  const text = Buffer.concat(chunks).toString('utf8');
  return text === '' ? null : JSON.parse(text);
}

const DATASETS_PATH = '/api/public/v2/datasets';

// `override` answers a request in the place of the server, for the tests of failures.
export async function startFakeLangfuse(override: (request: ReceivedRequest) => FakeAnswer | null = () => null): Promise<FakeLangfuse> {
  const received: ReceivedRequest[] = [];
  const datasets = new Map<string, Record<string, unknown>>();
  const items = new Map<string, Record<string, unknown>>();
  const scores = new Map<string, CreateScoreRequest>();
  const spans = new Map<string, ReceivedSpan>();

  function answer({ method, path, body }: ReceivedRequest): FakeAnswer {
    const record = body as Record<string, unknown>;
    if (method === 'GET' && path.startsWith(`${DATASETS_PATH}/`)) {
      const dataset = datasets.get(decodeURIComponent(path.slice(DATASETS_PATH.length + 1)));
      return dataset === undefined ? { status: 404, body: '{"message":"Dataset not found"}' } : { status: 200, body: JSON.stringify(dataset) };
    }
    if (method === 'POST' && path === DATASETS_PATH) {
      const dataset = { id: 'made-by-the-server', ...record };
      datasets.set(String(record.name), dataset);
      return { status: 200, body: JSON.stringify(dataset) };
    }
    if (method === 'POST' && path === '/api/public/scores') {
      const batch = body as CreateScoreRequest[];
      if (!Array.isArray(batch) || batch.length > 100) {
        return { status: 400, body: '{"message":"Invalid request data"}' };
      }
      for (const score of batch) {
        scores.set([score.id, score.name, score.timestamp?.slice(0, 10)].join(' '), score);
      }
      return { status: 202, body: '{"message":"Accepted"}' };
    }
    if (method === 'POST' && path === '/api/public/otel/v1/traces') {
      const batch = (body as TraceBody).resourceSpans.flatMap((resource) => resource.scopeSpans.flatMap((scope) => scope.spans));
      for (const span of batch) {
        spans.set([span.traceId, span.spanId, span.startTimeUnixNano].join(' '), span);
      }
      return { status: 200, body: '{}' };
    }
    if (method === 'POST' && path === '/api/public/dataset-items') {
      if (!datasets.has(String(record.datasetName))) {
        return { status: 404, body: '{"message":"Dataset not found"}' };
      }
      items.set(String(record.id), record);
      return { status: 200, body: JSON.stringify({ status: 'ACTIVE', ...record }) };
    }
    return { status: 405, body: '{}' };
  }

  const server = createServer(async (request, response) => {
    const { authorization } = request.headers;
    const item: ReceivedRequest = { method: request.method ?? '', path: request.url ?? '', authorization, body: await bodyOf(request) };
    received.push(item);
    const { status, body = '', headers = {} } = override(item) ?? answer(item);
    response.writeHead(status, { 'content-type': 'application/json', ...headers });
    response.end(body);
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;

  return {
    baseUrl: `http://127.0.0.1:${port}`,
    received,
    datasets,
    items,
    scores,
    spans,
    close: () =>
      new Promise((resolve) => {
        server.closeAllConnections();
        server.close(() => resolve());
      }),
  };
}
