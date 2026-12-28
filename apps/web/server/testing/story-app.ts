// Starts the web app with one project read from a PowerPoint, for the tests of its story, and speaks
// to it as the page does. No request can reach a model: `fetch` is always a fake one.
import assert from 'node:assert/strict';
import { cp, mkdir, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { TestContext } from 'node:test';
import { runCli } from '../../../cli/src/cli.ts';
import type { CliIo } from '../../../cli/src/cli.ts';
import { takeIn } from '../../../cli/src/take-in.ts';
import { fixtureDeckPath } from '../../../media-executor/src/testing/fixture-decks.ts';
import type { MessagesRequestBody } from '../../../orchestrator/gateway/model-gateway.ts';
import type { FakeAnswer } from '../../../orchestrator/gateway/testing/fake-anthropic.ts';
import type { ScriptServer } from '../../../script-editor/server.ts';
import { NO_NETWORK } from '../../../script-editor/testing/editor-client.ts';
import { createFolderProjects } from '../folder-projects.ts';
import type { RunCommand } from '../make-video.ts';
import type { StoryDoneReply, StoryPage, StoryPageReply, StoryPrice, StoryPriceReply, StoryView } from '../story-types.ts';
import { LOCAL_PRINCIPAL, startWebApp } from '../web-app.ts';

export const FAKE_KEY = 'test-key-not-real';
export const QUESTION = { audience: 'client', outcome: 'Choose a plan' } as const;
const quiet = { stdout: { write: () => true }, stderr: { write: () => true } };

const scratch = await mkdtemp(join(tmpdir(), 'briefrender-story-app-'));
export const removeScratch = () => rm(scratch, { recursive: true, force: true });
// Read once and copied for each test. Its slides have no pictures, which would need LibreOffice.
const draft = join(scratch, 'draft');
assert.equal(await runCli(['decompose', fixtureDeckPath('charts'), '--out', draft, '--skip-slide-images'], quiet), 0);

// Answers as a model would: two points with the source's own words, and "supported" for each claim.
export function goodAnswer({ messages }: MessagesRequestBody): FakeAnswer {
  const prompt = messages[0].content[0].text;
  const claims = [...prompt.matchAll(/<claim id="([a-z0-9_]+)"/g)].map(([, id]) => ({ claim_id: id, supported: true, proved_by: [], reason: 'It says so.' }));
  const passages = [...prompt.matchAll(/<passage id="(p[0-9a-z_]+)"[^>]*>\n([^\n]+)/g)].slice(0, 2);
  const points = passages.map(([, id, line], index) => ({
    heading: `Point ${'one two'.split(' ')[index]}`,
    statements: [{ text: 'The source says this.', quotes: [{ passage_id: id, quote: line }] }],
  }));
  const reply = claims.length > 0 ? { verdicts: claims } : { title: 'Written by a model', points, left_out: [] };
  return { text: JSON.stringify(reply), usage: { input_tokens: 1_000, output_tokens: 200 } };
}

export interface StoryApp {
  folder: string;
  origin: string;
  server: ScriptServer;
  // Speaks to another project of the same app from now on.
  switchTo(prefix: string): Promise<void>;
  // '/projects/<id>'
  prefix: string;
  post<Reply = StoryDoneReply>(name: string, body: unknown, headers?: Record<string, string>): Promise<Reply>;
  page(): Promise<StoryPage>;
  // Waits until no work is going on.
  settled(): Promise<StoryPage>;
  story(): Promise<StoryView>;
  price(): Promise<StoryPrice>;
}

interface StoryAppOptions {
  key?: string;
  // More of the environment, such as the variables of tracking.
  env?: Record<string, string>;
  fetch?: typeof fetch;
  runCommand?: RunCommand;
  folder?: string;
  // The HTML of a saved web page to start from.
  page?: string;
  terminal?: CliIo;
}

export async function openStoryApp(t: TestContext, options: StoryAppOptions = {}): Promise<StoryApp> {
  let { folder } = options;
  // A saved web page, which has no slides.
  if (options.page !== undefined) {
    folder = join(await mkdtemp(join(scratch, 'videos-')), 'Page');
    const taken = await takeIn({ filename: 'page.html', bytes: Buffer.from(options.page) }, { outputDir: folder, fetch: NO_NETWORK });
    assert.equal(taken.status, 'ready');
  }
  if (folder === undefined) {
    folder = join(await mkdtemp(join(scratch, 'videos-')), 'Charts');
    await mkdir(folder);
    await cp(draft, folder, { recursive: true });
  }
  const store = await createFolderProjects(join(folder, '..'));
  const started = await startWebApp({
    store,
    runCommand: options.runCommand ?? ((argv, io) => runCli(argv, io)),
    links: { fetch: NO_NETWORK },
    story: { env: { ANTHROPIC_API_KEY: options.key, ...options.env }, fetch: options.fetch ?? NO_NETWORK },
    voice: { elevenLabsApiKey: undefined, fetch: NO_NETWORK },
    port: 0,
    terminal: options.terminal ?? quiet,
    hasSay: false,
  });
  assert.ok(started.status === 'listening', JSON.stringify(started));
  const { server } = started;
  t.after(() => server.close('SIGTERM'));
  const { origin } = new URL(server.address);
  let prefix = `/projects/${(await store.list(LOCAL_PRINCIPAL))[0]?.id}`;
  let token = '';
  async function switchTo(newPrefix: string): Promise<void> {
    prefix = newPrefix;
    const html = await (await fetch(`${origin}${prefix}/story`)).text();
    token = /name="script-token" content="([0-9a-f]{64})"/.exec(html)?.[1] ?? assert.fail(html);
  }
  await switchTo(prefix);

  async function post<Reply>(name: string, body: unknown, headers: Record<string, string> = {}): Promise<Reply> {
    const sent = { origin, 'x-script-token': token, 'content-type': 'application/json', ...headers };
    const response = await fetch(`${origin}${prefix}/story/${name}`, { method: 'POST', headers: sent, body: JSON.stringify(body) });
    return (await response.json()) as Reply;
  }
  async function page(): Promise<StoryPage> {
    const reply = (await (await fetch(`${origin}${prefix}/story/page`)).json()) as StoryPageReply;
    return reply.ok ? reply : assert.fail(reply.messages.join());
  }
  async function settled(): Promise<StoryPage> {
    for (;;) {
      const now = await page();
      if (now.files !== null) return now;
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
  }
  async function story(): Promise<StoryView> {
    return (await settled()).files?.story ?? assert.fail('no story');
  }
  async function price(): Promise<StoryPrice> {
    const reply = await post<StoryPriceReply>('price', QUESTION);
    return reply.ok ? reply.price : assert.fail(reply.messages.join());
  }
  return { folder, origin, server, prefix, switchTo, post, page, settled, story, price };
}
