// A small stand-in for a Langfuse server on this machine's loopback address. It keeps datasets
// and items the way the endpoints are described in @langfuse/core: an item is written over when
// its id is already there. Nobody has compared it with a real server.
import { createServer } from 'node:http';
import type { IncomingMessage } from 'node:http';
import type { AddressInfo } from 'node:net';

export interface ReceivedRequest {
  method: string;
  path: string;
  authorization: string | undefined;
  body: unknown;
}

export interface FakeLangfuse {
  baseUrl: string;
  received: ReceivedRequest[];
  datasets: Map<string, Record<string, unknown>>;
  items: Map<string, Record<string, unknown>>;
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

  function answer({ method, path, body }: ReceivedRequest): FakeAnswer {
    const record = body as Record<string, unknown>;
    if (method === 'GET' && path.startsWith(`${DATASETS_PATH}/`)) {
      const dataset = datasets.get(decodeURIComponent(path.slice(DATASETS_PATH.length + 1)));
      return dataset === undefined ? { status: 404, body: '{"message":"Dataset not found"}' } : { status: 200, body: JSON.stringify(dataset) };
    }
    if (method === 'POST' && path === DATASETS_PATH) {
      datasets.set(String(record.name), record);
      return { status: 200, body: JSON.stringify({ id: 'made-by-the-server', ...record }) };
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
    close: () =>
      new Promise((resolve) => {
        server.closeAllConnections();
        server.close(() => resolve());
      }),
  };
}
