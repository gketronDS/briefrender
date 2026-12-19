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

// How a file is written. A parameter only so a test can make a write fail;
// the real command always uses the default.
export type WriteTextFile = (path: string, text: string) => Promise<void>;

function writeUtf8File(path: string, text: string): Promise<void> {
  return writeFile(path, text, 'utf8');
}

export function withReplyCache(
  inner: ModelGateway,
  cacheDir: string,
  writeTextFile: WriteTextFile = writeUtf8File,
): ModelGateway {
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

  // A folder where a file should be, or a file where a folder should be.
  function blockedPath(path: string, request: TextRequest): GatewayError {
    return new GatewayError(
      'cache_corrupt',
      `The saved-reply location ${path} cannot be used: part of that path is a file where a folder is needed, or a folder where a file is needed. Move it out of the way and run again.`,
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
      if (isFolderMixUp(error)) throw blockedPath(path, request);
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
  // either no file or the whole file, never half of one. By now the reply has
  // been received and billed, so a failure here says so and carries the usage.
  async function writeEntry(
    path: string,
    request: TextRequest,
    body: MessagesRequestBody,
    reply: ModelReply<unknown>,
  ): Promise<void> {
    const entry = { format: REPLY_CACHE_FORMAT, gateway: inner.name, request: body, value: reply.value, usage: reply.usage };
    const temporaryPath = `${path}.${randomUUID()}.tmp`;
    try {
      await mkdir(dirname(path), { recursive: true });
      await writeTextFile(temporaryPath, JSON.stringify(entry));
      await rename(temporaryPath, path);
    } catch (error) {
      await rm(temporaryPath, { force: true });
      throw new GatewayError(
        'cache_write_failed',
        `The reply to request "${request.label}" was received and paid for but could not be saved to ${path}, so running again will ask for it again.`,
        { cause: error, requestLabel: request.label, usage: reply.usage },
      );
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
      if (typeof reply.value !== 'string') throw unusableReply(request, 'it is not text', reply.usage);
      await writeEntry(path, request, body, reply);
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
      if (!request.schema.safeParse(reply.value).success) {
        throw unusableReply(request, `it does not match the shape ${request.schemaName}`, reply.usage);
      }
      await writeEntry(path, request, body, reply);
      return { ...reply, fromCache: false };
    },
  };
}

function isMissingFile(error: unknown): boolean {
  return error instanceof Error && 'code' in error && error.code === 'ENOENT';
}

function isFolderMixUp(error: unknown): boolean {
  return error instanceof Error && 'code' in error && (error.code === 'ENOTDIR' || error.code === 'EISDIR');
}

// The inner gateway answered, but with something that must not be saved:
// writing it would plant a corrupt entry. The reply was billed, so usage is kept.
function unusableReply(request: TextRequest, reason: string, usage: TokenUsage): GatewayError {
  return new GatewayError('invalid_reply', `The reply to request "${request.label}" was not saved: ${reason}.`, {
    requestLabel: request.label,
    usage,
  });
}
