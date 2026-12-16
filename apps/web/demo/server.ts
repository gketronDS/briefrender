// Disclosed local scaffolding for FAC-101: loopback-only static server for the example scene.
// It is not the production stack; it only serves the page, the fixture and one local sample file.
import { createReadStream } from 'node:fs';
import { stat } from 'node:fs/promises';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { FixtureRole, Observation, ObservationPacket } from './contracts.ts';

import { sourcePacket } from './source-packet.ts';
import { startSettingsApp } from '../../settings-demo/server.ts';
import { prepareDemonstrationDecision, type DemonstrationDecisionRequest } from './decision.ts';
import { buildBatchPreview } from './message-batch.ts';
import { collectSubmission, submitApproved } from './live-batch.ts';
import { loadReplay, type BatchReplay } from './replay.ts';
import { createDirector } from './director-thread.ts';
import { handleDirectorRoute, type SceneAccess } from './director-routes.ts';
import exampleScene from './fixtures/example-scene.json' with { type: 'json' };

type Route = [file: string, type: string];
const here = (p: string) => fileURLToPath(new URL(p, import.meta.url));
const ROUTES: Record<string, Route> = {
  '/scene': [here('./scene.html'), 'text/html; charset=utf-8'],
  '/scene/example.json': [here('./fixtures/example-scene.json'), 'application/json'],
};

async function send(req: IncomingMessage, res: ServerResponse, file: string, type: string) {
  const info = await stat(file).catch(() => null);
  if (!info?.isFile()) return void res.writeHead(404, { 'content-type': 'text/plain' }).end('Not found');
  const range = /^bytes=(\d*)-(\d*)$/.exec(req.headers.range ?? '');
  let [start, end] = [0, info.size - 1];
  if (range) {
    start = range[1] ? Number(range[1]) : Math.max(0, info.size - Number(range[2]));
    end = range[1] && range[2] ? Math.min(Number(range[2]), end) : end;
    if (start > end) return void res.writeHead(416, { 'content-range': `bytes */${info.size}` }).end();
  }
  res.writeHead(range ? 206 : 200, {
    'content-type': type,
    'content-length': end - start + 1,
    'accept-ranges': 'bytes',
    ...(range && { 'content-range': `bytes ${start}-${end}/${info.size}` }),
  });
  createReadStream(file, { start, end }).pipe(res);
}

const json = (res: ServerResponse, status: number, body: unknown) =>
  res.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(body));

export interface DemoServerOptions {
  port?: number;
  mediaDir?: string;
  fault?: string | null;
  replay?: BatchReplay;
  sourcePort?: number;
}

export async function startDemoServer(
  { port = 4173, mediaDir = here('./media/'), fault = process.env.DEMO_FAULT, replay = null, sourcePort }: DemoServerOptions = {},
): Promise<Server> {
  const routes: Record<string, Route> = { ...ROUTES, '/media/example.mp4': [join(mediaDir, 'example.mp4'), 'video/mp4'] };
  // Tests and the one-command demo get an isolated source. An external source owns its own lifetime.
  let ownedSource: Server | undefined;
  if (sourcePort === undefined) {
    ownedSource = await startSettingsApp(0, fault);
    sourcePort = (ownedSource.address() as AddressInfo).port;
  }
  if (!Number.isInteger(sourcePort) || sourcePort < 1 || sourcePort > 65535) throw new Error('Invalid source port.');
  const sourceOrigin = `http://127.0.0.1:${sourcePort}`;
  async function readSourcePacket(): Promise<ObservationPacket> {
    const response = await fetch(sourceOrigin + '/app/observations', { redirect: 'error', signal: AbortSignal.timeout(5000) });
    if (!response.ok) throw new Error('Source observations unavailable.');
    const packet = await response.json();
    return sourcePacket.parse(packet);
  }
  // This single-scene demo keeps at most one creator-selected attempt per fixture role.
  // Reset starts a new probe run; selected records live until replacement or server restart.
  const selectedByRole = new Map<FixtureRole, Observation>();
  // Only an explicit prepare replaces this scene's request. Restart clears it.
  let preparedRequest: DemonstrationDecisionRequest | null = null;
  // One Director thread per server process, with the same lifetime as the selection above.
  const sceneAccess: SceneAccess = {
    director: createDirector(),
    selectedAttempts: () => Array.from(selectedByRole.values()),
    adoptRequest: (request) => { preparedRequest = request; },
  };
  // Validation and receipts stay with the collector in live-batch.ts; the thread only learns
  // the outcome that was already validated against the stored request.
  async function deliverToThread(state: Awaited<ReturnType<typeof collectSubmission>>) {
    if (!state.done || !('request' in state)) return;
    const delivery = { requestId: state.request.id, summary: state.summary, result: state.result };
    try {
      // A refusal (ok: false) is normal and ignored: the thread already has this outcome,
      // or it is waiting for a different request.
      await sceneAccess.director.deliverDecision(delivery);
    } catch (error) {
      // The collection itself succeeded, so its answer must not become a 503.
      console.error('Could not deliver the collected decision to the Director thread:', error);
    }
  }
  const api: Record<string, (url: URL, res: ServerResponse) => void> = {
    'GET /scene/replay': (_url, res) => json(res, 200, replay),
    'GET /scene/claude-preview': async (url, res) => {
      // Bind the preview to the snapshot on this tab, even if another tab prepares again.
      const request = preparedRequest;
      if (!request || url.searchParams.get('requestId') !== request.id) {
        return json(res, 409, { error: 'Reload the scene and inspect the current prepared request.' });
      }
      try {
        const preview = await buildBatchPreview({ workspace: request }, 1);
        json(res, 200, preview);
      } catch {
        json(res, 500, { error: 'Could not build the Claude preview.' });
      }
    },
    'GET /scene/demonstration-request': (url, res) => {
      json(res, 200, preparedRequest);
    },
    'POST /scene/demonstration-request': (url, res) => {
      const selectedAttempts = Array.from(selectedByRole.values());
      const request = prepareDemonstrationDecision(selectedAttempts, exampleScene.goal);
      if (!request) {
        return json(res, 409, { error: 'Keep at least one attempt before preparing a request.' });
      }
      preparedRequest = request;
      json(res, 200, request);
    },
    'GET /scene/selected-observations': (url, res) => {
      json(res, 200, Array.from(selectedByRole.values()));
    },
    'POST /scene/selected-observations': async (url, res) => {
      // Resolve the selection against a server record. The timestamp also distinguishes
      // a stale tab's probe from a reused run/probe number after a server restart.
      const probeId = url.searchParams.get('probeId');
      const recordedAt = url.searchParams.get('at');
      const packet = await readSourcePacket();
      const observation = packet.observations.find((attempt) =>
        attempt.probeId === probeId && attempt.at === recordedAt
      );
      if (!observation?.outcome) {
        return json(res, 409, { error: 'This attempt is no longer available. Reload the scene.' });
      }
      const role = observation.environment.actorRole;
      selectedByRole.set(role, observation);
      json(res, 200, Array.from(selectedByRole.values()));
    },
    'GET /scene/observations': async (_url, res) => {
      json(res, 200, await readSourcePacket());
    },
  };
  const server = createServer(async (req, res) => {
    res.setHeader('X-Frame-Options', 'DENY');
    const url = new URL(req.url ?? '/', 'http://localhost');
    // Director routes answer their own failures, so they stay outside the 502 below.
    if (await handleDirectorRoute(req, res, url, sceneAccess)) return;
    if (url.pathname === '/scene/submission') {
      const port = req.socket.localPort;
      const localHosts = [`localhost:${port}`, `127.0.0.1:${port}`];
      if (!localHosts.includes(req.headers.host ?? '')) return json(res, 403, { error: 'Use the local scene.' });
      const hash = url.searchParams.get('hash') ?? '';
      if (!/^[a-f0-9]{64}$/.test(hash)) return json(res, 400, { error: 'Invalid preview digest.' });
      res.setHeader('Cache-Control', 'no-store');
      if (req.method === 'GET') {
        try {
          const state = await collectSubmission(hash);
          await deliverToThread(state);
          return json(res, 200, state);
        } catch {
          return json(res, 503, { error: 'Could not collect the batch. Check the server key and connection.' });
        }
      }
      if (req.method !== 'POST' || req.headers.origin !== `http://${req.headers.host}`) {
        return json(res, 403, { error: 'Approve the submission on this scene.' });
      }
      const request = preparedRequest;
      if (!request) return json(res, 409, { error: 'Prepare the request again.' });
      if (!process.env.ANTHROPIC_API_KEY) return json(res, 503, { error: 'Set ANTHROPIC_API_KEY and restart the server.' });
      try {
        const preview = await buildBatchPreview({ workspace: request }, 1);
        if (preparedRequest !== request || preview.trials[0].paramsHash !== hash) {
          return json(res, 409, { error: 'The preview changed. Review the current request.' });
        }
        await submitApproved(request, preview);
        return json(res, 200, { hash });
      } catch {
        return json(res, 500, { error: 'Could not confirm submission. Inspect the receipt and provider history.' });
      }
    }
    const handler = api[`${req.method} ${url.pathname}`];
    try {
      if (handler) return await handler(url, res);
      if (req.method === 'GET' && url.pathname === '/app') {
        const host = req.headers.host?.split(':')[0] === 'localhost' ? 'localhost' : '127.0.0.1';
        const location = `http://${host}:${sourcePort}/app?scenePort=${req.socket.localPort}`;
        return res.writeHead(302, { location }).end();
      }
      // Keep existing scripted callers on the two controlled actions; no arbitrary forwarding.
      const routeKey = `${req.method} ${url.pathname}`;
      if (routeKey === 'POST /app/reset' || routeKey === 'GET /app/settings') {
        const actionUrl = sourceOrigin + url.pathname + url.search;
        const response = await fetch(actionUrl, {
          method: req.method, redirect: 'error', signal: AbortSignal.timeout(5000),
        });
        return json(res, response.status, await response.json());
      }
    } catch {
      return json(res, 502, { error: 'Settings workspace unavailable.' });
    }
    const route = routes[url.pathname];
    if (req.method !== 'GET' || !route) return res.writeHead(404).end('Not found');
    send(req, res, ...route).catch(() => res.writeHead(500).end('Server error'));
  });
  server.once('close', () => ownedSource?.close());
  return new Promise((resolve, reject) => {
    server.once('error', error => {
      ownedSource?.close();
      reject(error);
    });
    server.listen(port, '127.0.0.1', () => resolve(server));
  });
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const replay = await loadReplay(process.argv.slice(2));
  const configuredPort = process.env.DEMO_SOURCE_PORT;
  const sourcePort = configuredPort === undefined ? undefined : Number(configuredPort);
  const server = await startDemoServer({ replay, sourcePort });
  console.log(`Example scene: http://localhost:${(server.address() as AddressInfo).port}/scene`);
}
