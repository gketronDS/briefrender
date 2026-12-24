// A fake `fetch` that answers as GitHub's REST interface would. It never performs I/O: it does
// not call the real fetch, so no test can reach GitHub. It records every request.
export const API_ROOT = 'https://api.github.com/repos/example-org/example-repo';

export interface FakeReply {
  status?: number;
  headers?: Record<string, string>;
  // Sent as JSON, unless `body` is given, which is sent as it is.
  json?: unknown;
  body?: BodyInit;
}

export interface RecordedRequest {
  url: string;
  // The part after API_ROOT, for example '/pulls/3'.
  path: string;
  headers: Headers;
  redirect: RequestRedirect | undefined;
}

export type FakeAnswer = (path: string, request: RecordedRequest) => FakeReply | Promise<FakeReply>;

export function createFakeGitHub(answer: FakeAnswer) {
  const requests: RecordedRequest[] = [];
  const concurrency = { now: 0, most: 0 };

  const fakeFetch = async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
    const url = String(input);
    if (!url.startsWith(API_ROOT)) {
      throw new Error(`The fake was asked for an address outside the repository: ${url}`);
    }
    const request = { url, path: url.slice(API_ROOT.length), headers: new Headers(init?.headers), redirect: init?.redirect };
    requests.push(request);
    concurrency.now += 1;
    concurrency.most = Math.max(concurrency.most, concurrency.now);
    try {
      // One turn of the event loop, so requests sent together really overlap.
      await new Promise((resolve) => setImmediate(resolve));
      const reply = await answer(request.path, request);
      return new Response(reply.body ?? JSON.stringify(reply.json ?? null), { status: reply.status ?? 200, headers: reply.headers });
    } finally {
      concurrency.now -= 1;
    }
  };
  return { fetch: fakeFetch as typeof fetch, requests, concurrency };
}
