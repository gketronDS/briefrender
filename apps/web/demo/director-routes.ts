// HTTP routes for the Director thread on the local scene. Thread rules live in
// director-thread.ts; this file only reads requests, checks them and writes answers.
import type { IncomingMessage, ServerResponse } from 'node:http';
import { z } from 'zod';
import type { Observation } from './contracts.ts';
import type { DemonstrationDecisionRequest } from './decision.ts';
import type { Director } from './director-thread.ts';

export interface SceneAccess {
  director: Director;
  selectedAttempts(): Observation[];                       // the scene's kept attempts, read at call time
  adoptRequest(request: DemonstrationDecisionRequest): void; // makes it the scene's prepared request
}

const threadPath = '/scene/director/thread';
// A goal is at most 500 characters, so a larger body is not a goal and is refused unread.
const maxBodyBytes = 4096;
const startThreadBody = z.object({ goal: z.string() });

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

// Returns the goal string, or null when the body is not JSON shaped like { "goal": string }.
function parseGoal(bodyText: string): string | null {
  let parsedBody: unknown;
  try {
    parsedBody = JSON.parse(bodyText);
  } catch {
    return null;
  }
  const checked = startThreadBody.safeParse(parsedBody);
  return checked.success ? checked.data.goal : null;
}

async function startThread(req: IncomingMessage, res: ServerResponse, scene: SceneAccess) {
  // Trust boundary: only the scene page itself may start a thread. The Host check stops a
  // DNS-rebinding page (its Host names the attacker's domain); the Origin check stops a
  // cross-site form post (its browser sets an Origin that does not match the Host).
  const port = req.socket.localPort;
  const localHosts = [`localhost:${port}`, `127.0.0.1:${port}`];
  if (!localHosts.includes(req.headers.host ?? '')) {
    return sendJson(res, 403, { error: 'Use the local scene.' });
  }
  if (req.headers.origin !== `http://${req.headers.host}`) {
    return sendJson(res, 403, { error: 'Use the local scene.' });
  }
  const bodyText = await readCappedBody(req);
  const goal = bodyText === null ? null : parseGoal(bodyText);
  if (goal === null) {
    return sendJson(res, 400, { error: 'Send a JSON body with a goal.' });
  }

  const outcome = await scene.director.start(goal, scene.selectedAttempts());
  if (!outcome.ok) {
    const refusalStatus = outcome.code === 'invalid_input' ? 400 : 409;
    return sendJson(res, refusalStatus, { error: outcome.reason });
  }
  // The existing preview and submission routes read the scene's prepared request. Adopting
  // the frozen revision's request lets them price and submit exactly what the thread holds.
  const latestRevision = outcome.view.revisions[outcome.view.revisions.length - 1];
  scene.adoptRequest(latestRevision.request);
  sendJson(res, 200, outcome.view);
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
