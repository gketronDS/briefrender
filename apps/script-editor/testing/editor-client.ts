// Starts the editor on a free port for a test, and speaks to it as the page does.
import assert from 'node:assert/strict';
import { request as httpRequest } from 'node:http';
import type { TestContext } from 'node:test';
import type { CliIo } from '../../cli/src/cli.ts';
import type { OutcomeTracking } from '../../cli/src/outcome-recording.ts';
import type { VoiceEnvironment } from '../../cli/src/voice-elevenlabs.ts';
import type { ScriptView, ViewReply } from '../script-types.ts';
import type { EditorTools } from '../take-actions.ts';
import { startScriptServer } from '../server.ts';
import type { ScriptServer, ScriptServerOptions } from '../server.ts';

export interface Answer {
  status: number;
  headers: Record<string, string | string[] | undefined>;
  text: string;
}

export interface EditorClient {
  server: ScriptServer;
  origin: string;
  token: string;
  // What the server wrote to the terminal so far.
  terminal: () => string;
  // Any request at all. node:http, because fetch does not let a caller choose Host or Origin.
  send(method: string, path: string, headers?: Record<string, string>, body?: string | Buffer): Promise<Answer>;
  // A change as the page sends it.
  change(path: string, body: unknown): Promise<Answer>;
  // A recording as the page sends it. `change` replaces headers.
  record(sceneId: string, body: string | Buffer, change?: Record<string, string>): Promise<Answer>;
  view(): Promise<ScriptView>;
}

export const NO_NETWORK = (async () => {
  throw new Error('this test must not send anything');
}) as unknown as typeof fetch;

export interface EditorOptions {
  voice?: Partial<VoiceEnvironment>;
  tools?: EditorTools;
  video?: ScriptServerOptions['video'];
  hasSay?: boolean;
  tracking?: OutcomeTracking;
  tracesLimitMs?: number;
  // Takes the place of the terminal that `terminal()` reads.
  terminal?: CliIo;
  uploadsFolder?: string;
}

export async function openEditor(t: TestContext, folder: string, options: EditorOptions = {}): Promise<EditorClient> {
  let printed = '';
  const stream = { write: (text: string) => (printed += text) };
  const started = await startScriptServer({
    folder,
    port: 0,
    voice: { elevenLabsApiKey: undefined, fetch: NO_NETWORK, ...options.voice },
    tools: options.tools,
    tracking: options.tracking,
    tracesLimitMs: options.tracesLimitMs,
    video: options.video,
    hasSay: options.hasSay ?? false,
    uploadsFolder: options.uploadsFolder,
    terminal: options.terminal ?? { stdout: stream, stderr: stream },
  });
  assert.equal(started.status, 'listening', JSON.stringify(started));
  const { server } = started as Extract<typeof started, { status: 'listening' }>;
  t.after(() => server.close('SIGTERM'));
  return connectEditor(server, '', () => printed);
}

// `prefix` stands before the addresses of one video in the web app. `send` leaves it to the test.
export async function connectEditor(server: ScriptServer, prefix: string, terminal: () => string): Promise<EditorClient> {
  const { origin, port } = new URL(server.address);

  function send(method: string, path: string, headers: Record<string, string> = {}, body: string | Buffer = ''): Promise<Answer> {
    return new Promise((resolve, reject) => {
      const request = httpRequest({ host: '127.0.0.1', port, method, path, headers, agent: false }, (response) => {
        const chunks: Buffer[] = [];
        response.on('data', (chunk: Buffer) => chunks.push(chunk));
        response.on('error', reject);
        response.on('end', () => resolve({ status: response.statusCode ?? 0, headers: response.headers, text: Buffer.concat(chunks).toString('latin1') }));
      });
      request.on('error', reject);
      request.end(body);
    });
  }

  const html = (await send('GET', `${prefix}/`)).text;
  const token = /name="script-token" content="([0-9a-f]{64})"/.exec(html)?.[1] ?? assert.fail(html);
  async function view(): Promise<ScriptView> {
    const reply = JSON.parse(Buffer.from((await send('GET', `${prefix}/api/script`)).text, 'latin1').toString('utf8')) as ViewReply;
    assert.ok(reply.ok, JSON.stringify(reply));
    return reply.view;
  }
  return {
    server,
    origin,
    token,
    terminal,
    send,
    change: (path, body) => send('POST', `${prefix}${path}`, { origin, 'x-script-token': token, 'content-type': 'application/json' }, JSON.stringify(body)),
    record: async (sceneId, body, change = {}) => {
      const headers = { origin, 'x-script-token': token, 'content-type': 'audio/webm;codecs=opus', 'x-take-scene': sceneId, 'x-take-plan': (await view()).fingerprint };
      return send('POST', `${prefix}/api/take`, { ...headers, ...change }, body);
    },
    view,
  };
}

export function saveBody(view: ScriptView, texts: Record<string, string>) {
  const scenes = Object.entries(texts).map(([id, text]) => ({ id, text }));
  return { base_revision: view.revision, base_fingerprint: view.fingerprint, scenes };
}
