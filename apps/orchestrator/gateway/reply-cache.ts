// Keeps every reply on disk, keyed by a hash of the exact request, so asking
// the same question twice costs nothing the second time.
//
// The one rule: an entry is used only if the request stored inside it equals
// the request now being made. The file name (the hash) only finds the entry;
// the stored request is what proves it is the right one. An entry that cannot
// be read or does not check out stops the run, because quietly skipping it
// could hide a damaged folder and make a paid run cost more than approved.

import { randomUUID } from 'node:crypto';
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import * as z from 'zod';
import {
  GatewayError,
  canonicalJson,
  requestBody,
  sha256Hex,
  type JsonRequest,
  type MessagesRequestBody,
  type ModelGateway,
  type ModelReply,
  type TextRequest,
  type TokenUsage,
} from './model-gateway.ts';

export const REPLY_CACHE_FORMAT = 'briefrender-reply-cache/1';

// The name includes the gateway, so a reply made by a stand-in is never
// served to a run that would have paid for a real one.
export function replyCacheKey(gatewayName: string, body: MessagesRequestBody): string {
  return sha256Hex(canonicalJson({ format: REPLY_CACHE_FORMAT, gateway: gatewayName, body }));
}

// What an entry file holds. `request` and `value` are checked separately
// (against the current request, and against its schema), so they stay unknown here.
const cacheEntrySchema = z.object({
  format: z.string(),
  gateway: z.string(),
  request: z.unknown(),
  value: z.unknown(),
  usage: z.object({
    inputTokens: z.number().nonnegative(),
    outputTokens: z.number().nonnegative(),
    cacheReadTokens: z.number().nonnegative(),
    cacheWriteTokens: z.number().nonnegative(),
  }),
});

export function withReplyCache(inner: ModelGateway, cacheDir: string): ModelGateway {
  function entryPathFor(key: string): string {
    return join(cacheDir, key.slice(0, 2), `${key}.json`);
  }

  function corrupt(path: string, request: TextRequest, reason: string): GatewayError {
    return new GatewayError(
      'cache_corrupt',
      `The saved reply at ${path} is not usable (${reason}); delete it and run again.`,
      { requestLabel: request.label },
    );
  }

  // Returns the stored reply, or null when there is no entry yet.
  async function readEntry(
    path: string,
    request: TextRequest,
    body: MessagesRequestBody,
  ): Promise<{ value: unknown; usage: TokenUsage } | null> {
    let fileText: string;
    try {
      fileText = await readFile(path, 'utf8');
    } catch (error) {
      if (isMissingFile(error)) return null;
      throw corrupt(path, request, 'it could not be read');
    }

    let parsedJson: unknown;
    try {
      parsedJson = JSON.parse(fileText);
    } catch {
      throw corrupt(path, request, 'it is not valid JSON, perhaps from an interrupted write');
    }

    const checkedEntry = cacheEntrySchema.safeParse(parsedJson);
    if (!checkedEntry.success) throw corrupt(path, request, 'it does not have the expected fields');
    const entry = checkedEntry.data;

    if (entry.format !== REPLY_CACHE_FORMAT) throw corrupt(path, request, 'it has another format');
    if (entry.gateway !== inner.name) throw corrupt(path, request, 'it was made by another gateway');
    if (!isDeepStrictEqual(entry.request, body)) {
      throw corrupt(path, request, 'the request stored in it is not this request');
    }
    return { value: entry.value, usage: entry.usage };
  }

  // Write to a temporary name in the same folder, then rename: a reader sees
  // either no file or the whole file, never half of one.
  async function writeEntry(
    path: string,
    body: MessagesRequestBody,
    value: unknown,
    usage: TokenUsage,
  ): Promise<void> {
    const entry = { format: REPLY_CACHE_FORMAT, gateway: inner.name, request: body, value, usage };
    const temporaryPath = `${path}.${randomUUID()}.tmp`;
    await mkdir(dirname(path), { recursive: true });
    try {
      await writeFile(temporaryPath, JSON.stringify(entry), 'utf8');
      await rename(temporaryPath, path);
    } catch (error) {
      await rm(temporaryPath, { force: true });
      throw error;
    }
  }

  return {
    name: inner.name,

    async sendText(request: TextRequest): Promise<ModelReply<string>> {
      const body = requestBody(request);
      const path = entryPathFor(replyCacheKey(inner.name, body));

      const stored = await readEntry(path, request, body);
      if (stored !== null) {
        if (typeof stored.value !== 'string') throw corrupt(path, request, 'the saved reply is not text');
        return { value: stored.value, usage: stored.usage, fromCache: true };
      }

      const reply = await inner.sendText(request);
      await writeEntry(path, body, reply.value, reply.usage);
      return { ...reply, fromCache: false };
    },

    async sendJson<T>(request: JsonRequest<T>): Promise<ModelReply<T>> {
      const body = requestBody(request);
      const path = entryPathFor(replyCacheKey(inner.name, body));

      const stored = await readEntry(path, request, body);
      if (stored !== null) {
        const checkedValue = request.schema.safeParse(stored.value);
        if (!checkedValue.success) {
          throw corrupt(path, request, `the saved reply does not match the shape ${request.schemaName}`);
        }
        return { value: checkedValue.data, usage: stored.usage, fromCache: true };
      }

      const reply = await inner.sendJson(request);
      await writeEntry(path, body, reply.value, reply.usage);
      return { ...reply, fromCache: false };
    },
  };
}

function isMissingFile(error: unknown): boolean {
  return error instanceof Error && 'code' in error && error.code === 'ENOENT';
}
