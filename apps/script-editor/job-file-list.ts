// The files of the job folder that the page may load: only those that deck.json, voice.json,
// takes.json or presenter.json name, each under an address made from a hash. No path ever comes from a
// request, so a request cannot ask for another file.
import { createHash } from 'node:crypto';
import { open } from 'node:fs/promises';
import type { FileHandle } from 'node:fs/promises';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { pipeline } from 'node:stream/promises';
import { demuxerForClip } from '../../packages/render/src/ffmpeg/audio-steps.ts';
import { isSafeRelativePath } from '../../packages/contracts/src/safe-path.ts';
import { resolveJobFile } from '../media-executor/src/job-files.ts';
import { MAX_CAMERA_FILE_BYTES } from '../media-executor/src/voice/presenter-file.ts';
import { MAX_CLIP_BYTES } from '../media-executor/src/voice/voice-file.ts';

const FILE_ADDRESS = /^\/files\/([0-9a-f]{64})$/;
// A 1920-pixel-wide slide is a few megabytes.
const MAX_PICTURE_BYTES = 50_000_000;

const AUDIO_TYPES = { wav: 'audio/wav', mov: 'audio/mp4', mp3: 'audio/mpeg', aiff: 'audio/aiff' } as const;

interface JobFile {
  relativePath: string;
  contentType: string;
  maxBytes: number;
}

export interface JobFileList {
  // Each gives the file's address, with the editor's prefix. `contentHash` changes the address when the content changes.
  addPicture(relativePath: string, contentHash: string): string;
  // Null when the path is unsafe or is not an audio file.
  addClip(relativePath: string, contentHash: string): string | null;
  // The picture of a camera take. Null when the path is unsafe or is not an .mp4 file.
  addCameraVideo(relativePath: string, contentHash: string): string | null;
  // False when the address, given without the prefix, is not one of these files.
  send(request: IncomingMessage, response: ServerResponse, address: string): Promise<boolean>;
}

export function createJobFileList(realJobFolder: string, prefix: string): JobFileList {
  const files = new Map<string, JobFile>();

  function add(file: JobFile, contentHash: string): string {
    const key = createHash('sha256').update(JSON.stringify([file.relativePath, contentHash])).digest('hex');
    files.set(key, file);
    return `${prefix}/files/${key}`;
  }

  return {
    addPicture: (relativePath, contentHash) => add({ relativePath, contentType: 'image/png', maxBytes: MAX_PICTURE_BYTES }, contentHash),
    addClip: (relativePath, contentHash) => {
      const format = demuxerForClip(relativePath);
      if (format === null || !isSafeRelativePath(relativePath)) {
        return null;
      }
      return add({ relativePath, contentType: AUDIO_TYPES[format], maxBytes: MAX_CLIP_BYTES }, contentHash);
    },
    addCameraVideo: (relativePath, contentHash) => {
      if (!relativePath.endsWith('.mp4') || !isSafeRelativePath(relativePath)) {
        return null;
      }
      return add({ relativePath, contentType: 'video/mp4', maxBytes: MAX_CAMERA_FILE_BYTES }, contentHash);
    },
    send: async (request, response, address) => {
      const key = FILE_ADDRESS.exec(address)?.[1];
      const file = key === undefined ? undefined : files.get(key);
      if (file === undefined) {
        return false;
      }
      // Looked up again each time: the file may have become a link that leads elsewhere.
      const resolved = await resolveJobFile(realJobFolder, file.relativePath);
      if (typeof resolved === 'string') {
        return false;
      }
      return sendFile(request, response, resolved.path, file);
    },
  };
}

async function sendFile(request: IncomingMessage, response: ServerResponse, path: string, file: JobFile): Promise<boolean> {
  let handle: FileHandle;
  try {
    handle = await open(path, 'r');
  } catch {
    return false;
  }
  try {
    const { size } = await handle.stat();
    if (size === 0 || size > file.maxBytes) {
      return false;
    }
    const range = requestedRange(request.headers.range, size);
    if (range === 'unsatisfiable') {
      response.writeHead(416, { 'content-range': `bytes */${size}` }).end();
      return true;
    }
    const { start, end } = range ?? { start: 0, end: size - 1 };
    response.writeHead(range === null ? 200 : 206, {
      'content-type': file.contentType,
      'content-length': end - start + 1,
      'accept-ranges': 'bytes',
      ...(range === null ? {} : { 'content-range': `bytes ${start}-${end}/${size}` }),
    });
    // A browser often stops reading audio early; that ends the pipeline with an error of no interest.
    await pipeline(handle.createReadStream({ start, end, autoClose: false }), response).catch(() => undefined);
    return true;
  } finally {
    await handle.close();
  }
}

// A browser asks for a part of an audio or video file to jump within it. Only a single range is
// understood; for anything else the whole file is sent, which HTTP allows.
export function requestedRange(header: string | undefined, size: number): { start: number; end: number } | 'unsatisfiable' | null {
  const match = /^bytes=(\d{0,15})-(\d{0,15})$/.exec(header ?? '');
  if (match === null || (match[1] === '' && match[2] === '')) {
    return null;
  }
  const [, first = '', last = ''] = match;
  // 'bytes=-500' means the last 500 bytes.
  const start = first === '' ? Math.max(size - Number(last), 0) : Number(first);
  const end = first === '' || last === '' ? size - 1 : Math.min(Number(last), size - 1);
  return start > end ? 'unsatisfiable' : { start, end };
}
