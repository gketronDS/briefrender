// Fixture provider for checks: a loopback replacement for the Anthropic Message Batches API.
// Its replies are scripted by the test's `decide` function, never model judgment. It reports
// the model as `provider-stand-in`, so a stand-in decision cannot be mistaken for Claude's.
// It speaks only the three calls that submitApproved and collectSubmission make.
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { DemonstrationDecisionRequest } from './decision.ts';

export interface ProviderStandIn {
  origin: string;
  batchPosts: unknown[]; // every parsed POST body, in arrival order
  close(): Promise<void>;
}

// What the stand-in remembers about one created batch, so the results call can answer it.
interface StoredBatch {
  trialId: string;
  request: DemonstrationDecisionRequest;
}

// The subset of a batch create body the stand-in reads.
interface BatchCreateBody {
  requests: { custom_id: string; params: { messages: { content: string }[] } }[];
}

function sendJson(res: ServerResponse, status: number, body: unknown) {
  res.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(body));
}

async function readBody(req: IncomingMessage): Promise<string> {
  let body = '';
  for await (const chunk of req) body += chunk;
  return body;
}

// Returns the parsed body and what the stand-in keeps for it, or null when the body is unreadable:
// aborted, not JSON, or missing a field on the path to the first trial (that lookup then throws).
async function readBatch(req: IncomingMessage): Promise<{ body: unknown; stored: StoredBatch } | null> {
  try {
    const body: BatchCreateBody = JSON.parse(await readBody(req));
    const firstRequest = body.requests[0];
    const request: DemonstrationDecisionRequest = JSON.parse(firstRequest.params.messages[0].content);
    if (typeof firstRequest.custom_id !== 'string') return null;
    return { body, stored: { trialId: firstRequest.custom_id, request } };
  } catch {
    return null;
  }
}

export function startProviderStandIn(
  decide: (request: DemonstrationDecisionRequest) => unknown, // the `result` the fake reply carries
): Promise<ProviderStandIn> {
  const batchPosts: unknown[] = [];
  // Batches live as long as this stand-in; the IDs count up from 1.
  const batches = new Map<string, StoredBatch>();
  let origin = '';

  // readBatch and sendResults each guard what can throw: an exception escaping an async listener
  // would end the test process.
  async function createBatch(req: IncomingMessage, res: ServerResponse) {
    const batch = await readBatch(req);
    if (batch === null) return sendJson(res, 400, { error: 'Unreadable batch.' });
    batchPosts.push(batch.body);
    const id = `msgbatch_standin_${batches.size + 1}`;
    batches.set(id, batch.stored);
    sendJson(res, 200, { id, processing_status: 'in_progress', created_at: new Date().toISOString() });
  }

  function describeEndedBatch(id: string, res: ServerResponse) {
    const results_url = `${origin}/v1/messages/batches/${id}/results`;
    sendJson(res, 200, { id, processing_status: 'ended', results_url });
  }

  // One JSON line per trial; this stand-in only ever holds one trial per batch.
  function buildResultLine(stored: StoredBatch): string {
    const replyText = JSON.stringify({ result: decide(stored.request) });
    const message = {
      id: 'msg_standin', type: 'message', role: 'assistant', model: 'provider-stand-in',
      stop_reason: 'end_turn', content: [{ type: 'text', text: replyText }],
      usage: { input_tokens: 1, output_tokens: 1 },
    };
    const line = { custom_id: stored.trialId, result: { type: 'succeeded', message } };
    return JSON.stringify(line) + '\n';
  }

  function sendResults(stored: StoredBatch, res: ServerResponse) {
    let resultLine: string;
    try {
      resultLine = buildResultLine(stored); // runs the test's decide and serializes what it returns
    } catch {
      return sendJson(res, 500, { error: 'The scripted decision failed.' });
    }
    res.writeHead(200, { 'content-type': 'application/x-jsonl' }).end(resultLine);
  }

  const server = createServer(async (req, res) => {
    const path = req.url ?? '';
    if (req.method === 'POST' && path === '/v1/messages/batches') return createBatch(req, res);
    // GET /v1/messages/batches/<id> or GET /v1/messages/batches/<id>/results, for a known batch only.
    const batchPath = /^\/v1\/messages\/batches\/([^/]+)(\/results)?$/.exec(path);
    const batchId = batchPath?.[1] ?? '';
    const wantsResults = batchPath?.[2] !== undefined;
    const stored = batches.get(batchId);
    if (req.method === 'GET' && stored && !wantsResults) return describeEndedBatch(batchId, res);
    if (req.method === 'GET' && stored && wantsResults) return sendResults(stored, res);
    sendJson(res, 404, { error: 'Not a stand-in route.' });
  });

  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
      resolve({ origin, batchPosts, close: () => new Promise((done) => server.close(() => done())) });
    });
  });
}
