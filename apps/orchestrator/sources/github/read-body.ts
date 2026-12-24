// Reads a reply's body with a size limit. The declared Content-Length is not trusted: the
// bytes are counted as they arrive (after decompression), and reading stops at the limit.
import { replyTooLarge } from './github-errors.ts';

export async function readBoundedText(response: Response, maxBytes: number): Promise<string> {
  if (response.body === null) {
    return '';
  }
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let totalBytes = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) {
      break;
    }
    totalBytes += value.byteLength;
    if (totalBytes > maxBytes) {
      // Closes the connection. Not waited for, and a failure to close changes nothing.
      reader.cancel().catch(() => {});
      throw replyTooLarge(maxBytes);
    }
    chunks.push(value);
  }
  // Decoded once, at the end, so a character split between two chunks stays whole.
  return Buffer.concat(chunks).toString('utf8');
}
