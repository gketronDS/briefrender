import { readFile } from 'node:fs/promises';
import { createServer, type ServerResponse } from 'node:http';
import { fileURLToPath } from 'node:url';
import type { FixtureRole, Observation, ObservationPacket, SettingsResponse } from '../web/demo/contracts.ts';

function json(res: ServerResponse, status: number, body: unknown) {
  res.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(body));
}

export async function startSettingsApp(port: number, fault?: string | null) {
  const page = await readFile(new URL('./app.html', import.meta.url));
  let run: { id: string; role: FixtureRole } | null = null;
  let observations: Observation[] = [];
  let runCount = 0;
  const server = createServer((req, res) => {
    const url = new URL(req.url ?? '/', 'http://localhost');
    const route = `${req.method} ${url.pathname}`;
    if (route === 'GET /app') {
      return res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }).end(page);
    }
    if (route === 'GET /app/observations') {
      const packet: ObservationPacket = { run, observations };
      return json(res, 200, packet);
    }
    if (route === 'POST /app/reset') {
      const role = url.searchParams.get('role');
      if (role !== 'viewer' && role !== 'editor') return json(res, 400, { error: 'role must be viewer or editor' });
      run = { id: `run-${++runCount}`, role };
      observations = [];
      return json(res, 200, { run });
    }
    if (route !== 'GET /app/settings') return res.writeHead(404).end();
    if (!run) return json(res, 409, { error: 'No run. Reset with a role first.' });
    // The app records even a failed attempt so consumers can distinguish failure from denial.
    const attempt: Observation = {
      probeId: `${run.id}/obs-${observations.length + 1}`, runId: run.id, at: new Date().toISOString(),
      environment: { app: 'controlled-settings-app@1', actorRole: run.role }, action: 'open_workspace_settings',
    };
    observations.push(attempt);
    if (fault === 'settings') {
      attempt.outcome = { kind: 'failed', reason: 'tool_error' };
      return json(res, 500, { error: 'Injected settings failure' });
    }
    const body: SettingsResponse = run.role === 'editor'
      ? { allowed: true, control: 'Workspace name can be edited.' }
      : { allowed: false, reason: 'Viewers cannot open workspace settings.' };
    const status = body.allowed ? 200 : 403;
    attempt.outcome = { kind: 'observed', response: { status, body } };
    json(res, status, body);
  });
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, '127.0.0.1', resolve);
  });
  return server;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  await startSettingsApp(4174, process.env.DEMO_FAULT);
  console.log('Settings workspace: http://localhost:4174/app');
}
