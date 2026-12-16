// HTTP routes for the Director thread on the local scene. Thread rules live in
// director-thread.ts; this file only reads requests, checks them and writes answers.
import type { IncomingMessage, ServerResponse } from 'node:http';
import { z } from 'zod';
import type { Observation } from './contracts.ts';
import type { DemonstrationDecisionRequest } from './decision.ts';
import type { Director, StepOutcome } from './director-thread.ts';

export interface SceneAccess {
  director: Director;
  selectedAttempts(): Observation[];                       // the scene's kept attempts, read at call time
  adoptRequest(request: DemonstrationDecisionRequest): void; // makes it the scene's prepared request
}

const threadPath = '/scene/director/thread';
const replyPath = '/scene/director/reply';
// A goal is at most 500 characters and a reply at most 300, so a larger body is neither
// and is refused unread.
const maxBodyBytes = 4096;
const startThreadBody = z.object({ goal: z.string() });
const replyBody = z.object({ text: z.string() });

function sendJson(res: ServerResponse, status: number, body: unknown) {
  res.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(body));
}

// Resolves the body text, or null as soon as it grows past maxBodyBytes. Trust boundary:
// the cap keeps an oversized upload from being buffered in memory; the rest is discarded.
function readCappedBody(req: IncomingMessage): Promise<string | null> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let receivedBytes = 0;
    function onData(chunk: Buffer) {
      receivedBytes += chunk.length;
      if (receivedBytes > maxBodyBytes) {
        req.off('data', onData);
        req.off('end', onEnd);
        resolve(null);
        return;
      }
      chunks.push(chunk);
    }
    function onEnd() {
      resolve(Buffer.concat(chunks).toString('utf8'));
    }
    req.on('data', onData);
    req.on('end', onEnd);
    req.on('error', reject);
  });
}

// Returns the checked body, or null when the text is not JSON of the schema's shape.
function parseBody<T>(bodyText: string, schema: z.ZodType<T>): T | null {
  let parsedBody: unknown;
  try {
    parsedBody = JSON.parse(bodyText);
  } catch {
    return null;
  }
  const checked = schema.safeParse(parsedBody);
  return checked.success ? checked.data : null;
}

// Reads the capped body and checks its shape. When either fails it answers 400 with
// `badBodyMessage` and resolves null, so the caller only has to return.
async function readJsonBody<T>(
  req: IncomingMessage, res: ServerResponse, schema: z.ZodType<T>, badBodyMessage: string,
): Promise<T | null> {
  const bodyText = await readCappedBody(req);
  const body = bodyText === null ? null : parseBody(bodyText, schema);
  if (body === null) sendJson(res, 400, { error: badBodyMessage });
  return body;
}

// Trust boundary: only the scene page itself may change the thread. The Host check stops a
// DNS-rebinding page (its Host names the attacker's domain); the Origin check stops a
// cross-site form post (its browser sets an Origin that does not match the Host).
// Answers 403 and returns false when the request does not come from the local scene.
function isFromLocalScene(req: IncomingMessage, res: ServerResponse): boolean {
  const port = req.socket.localPort;
  const localHosts = [`localhost:${port}`, `127.0.0.1:${port}`];
  const hostIsLocal = localHosts.includes(req.headers.host ?? '');
  const originMatchesHost = req.headers.origin === `http://${req.headers.host}`;
  if (!hostIsLocal || !originMatchesHost) {
    sendJson(res, 403, { error: 'Use the local scene.' });
    return false;
  }
  return true;
}

// Answers a thread step: a refusal as 400 or 409, a success as 200 with the view.
function answerStep(res: ServerResponse, outcome: StepOutcome, scene: SceneAccess) {
  if (!outcome.ok) {
    const refusalStatus = outcome.code === 'invalid_input' ? 400 : 409;
    return sendJson(res, refusalStatus, { error: outcome.reason });
  }
  // The existing preview and submission routes read the scene's prepared request. Adopting
  // the frozen revision's request lets them price and submit exactly what the thread holds.
  // After a reply this replaces the earlier request, so its approved hash no longer matches.
  const latestRevision = outcome.view.revisions[outcome.view.revisions.length - 1];
  scene.adoptRequest(latestRevision.request);
  sendJson(res, 200, outcome.view);
}

async function startThread(req: IncomingMessage, res: ServerResponse, scene: SceneAccess) {
  if (!isFromLocalScene(req, res)) return;
  const body = await readJsonBody(req, res, startThreadBody, 'Send a JSON body with a goal.');
  if (body === null) return;

  const outcome = await scene.director.start(body.goal, scene.selectedAttempts());
  answerStep(res, outcome, scene);
}

// The reply freezes the attempts kept now, not those kept when the thread started.
async function replyToDirector(req: IncomingMessage, res: ServerResponse, scene: SceneAccess) {
  if (!isFromLocalScene(req, res)) return;
  const body = await readJsonBody(req, res, replyBody, 'Send a JSON body with a reply.');
  if (body === null) return;

  const outcome = await scene.director.reply(body.text, scene.selectedAttempts());
  answerStep(res, outcome, scene);
}

async function answerDirectorRoute(req: IncomingMessage, res: ServerResponse, url: URL, scene: SceneAccess) {
  const routeKey = `${req.method} ${url.pathname}`;
  if (routeKey === `GET ${threadPath}`) {
    sendJson(res, 200, await scene.director.read());
    return true;
  }
  if (routeKey === `POST ${threadPath}`) {
    await startThread(req, res, scene);
    return true;
  }
  if (routeKey === `POST ${replyPath}`) {
    await replyToDirector(req, res, scene);
    return true;
  }
  return false;
}

// Answers the request and resolves true when the path is a Director route; resolves false otherwise.
// It never rejects: the server's request listener has no catch for it, and a rejection there
// would end the process, so unexpected failures are logged and answered here.
export async function handleDirectorRoute(
  req: IncomingMessage, res: ServerResponse, url: URL, scene: SceneAccess,
): Promise<boolean> {
  try {
    return await answerDirectorRoute(req, res, url, scene);
  } catch (error) {
    console.error('Director route failed:', error);
    if (!res.headersSent) sendJson(res, 500, { error: 'The Director thread failed. Check the server log.' });
    return true;
  }
}
