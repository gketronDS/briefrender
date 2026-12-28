// A model service on this computer, for tests that need one outside the process that asks: it
// goes on when the asking process is killed. It costs nothing and reaches nobody.
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { text } from 'node:stream/consumers';
import { createFakeAnthropicFetch } from '../../gateway/testing/fake-anthropic.ts';
import type { FakeAnswer } from '../../gateway/testing/fake-anthropic.ts';
import type { MessagesRequestBody } from '../../gateway/model-gateway.ts';

export interface FakeModelServer {
  url: string;
  // The prompts that arrived, in order. The real service would have been paid for each.
  prompts: string[];
  close(): void;
}

// `answer` gives null to leave a request without an answer, as if it still took a while.
export async function startFakeModelServer(answer: (body: MessagesRequestBody) => Promise<FakeAnswer | null>): Promise<FakeModelServer> {
  const prompts: string[] = [];
  const server = createServer(async (request, response) => {
    const body = JSON.parse(await text(request)) as MessagesRequestBody;
    prompts.push(body.messages[0].content[0].text);
    const fakeAnswer = await answer(body);
    if (fakeAnswer === null) {
      return;
    }
    const { fetch: answering } = createFakeAnthropicFetch(() => fakeAnswer);
    const reply = await answering('http://127.0.0.1/', { method: 'POST', body: JSON.stringify(body) });
    response.writeHead(reply.status, { 'content-type': 'application/json' }).end(await reply.text());
  });
  await new Promise<void>((resolve) => { server.listen(0, '127.0.0.1', resolve); });
  const { port } = server.address() as AddressInfo;
  const close = (): void => {
    server.close();
    server.closeAllConnections();
  };
  return { url: `http://127.0.0.1:${port}`, prompts, close };
}
