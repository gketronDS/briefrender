// The messages between this program and the container that reads a stranger's file.
//
// Both directions look the same: one line of JSON (the header), then raw bytes. The container
// gets the request on its standard input and answers on its standard output, so it needs no
// folder of this computer and no network.
//
// The answer is written by a process that a hostile file may have taken over. Nothing here
// trusts it: checked-read-result.ts checks an answer before any of it is used.
import { z } from 'zod';

const NEWLINE = 0x0a;
// Room for the longest list of files allowed below, and for a long video's manifest. Longer JSON is not even parsed: a few hundred
// megabytes of it would keep this process busy for minutes.
const MAX_HEADER_BYTES = 4_000_000;

// The kinds of file there is a reader for.
const DeckFormatSchema = z.enum(['pptx', 'pdf', 'ipynb']);
const DocumentFormatSchema = z.enum(['docx', 'html', 'markdown', 'text']);

export const ReadRequestSchema = z.strictObject({
  filename: z.string(),
  render_slide_images: z.boolean(),
  // Where a document came from, which its source.json records. Null when only a deck, a PDF or a
  // notebook is wanted: a document is then refused as an unknown format.
  document: z.strictObject({ content_type: z.string(), url: z.string().optional(), read_at: z.string() }).nullable(),
});
export type ReadRequest = z.output<typeof ReadRequestSchema>;

// A file in the answer. The bytes follow the header in the order the files are listed.
const ListedFileSchema = z.strictObject({
  path: z.string().max(200),
  size: z.number().int().nonnegative(),
});

// Codes are printed as they are, so they can hold nothing but plain letters.
const CodeSchema = z.string().regex(/^[a-z_]{1,40}$/);

// What became of the slide pictures. The pictures themselves are named by the deck.
const SlideImagesReportSchema = z.discriminatedUnion('status', [
  z.strictObject({ status: z.literal('rendered'), widthPx: z.number().int().positive(), heightPx: z.number().int().positive() }),
  z.strictObject({ status: z.literal('skipped') }),
  z.strictObject({ status: z.literal('unavailable'), reason: CodeSchema, detail: z.string().max(2000) }),
]);

export const ReadAnswerSchema = z.discriminatedUnion('status', [
  z.strictObject({ status: z.literal('read'), format: DeckFormatSchema, slide_images: SlideImagesReportSchema, files: z.array(ListedFileSchema).max(20_000) }),
  // A document. Its source.json is all that follows.
  z.strictObject({ status: z.literal('document') }),
  // The file was read and turned down, for example because it is damaged.
  z.strictObject({ status: z.literal('refused'), code: CodeSchema, message: z.string().max(2000), format: DeckFormatSchema.or(DocumentFormatSchema).nullable() }),
]);
export type ReadAnswer = z.output<typeof ReadAnswerSchema>;

// `header` is a request or an answer of this file or of video-task-format.ts.
export function encodeMessage(header: object, bodies: readonly Uint8Array[]): Buffer {
  const headerLine = Buffer.from(`${JSON.stringify(header)}\n`, 'utf8');
  return Buffer.concat([headerLine, ...bodies]);
}

// Splits a message into its header (still unchecked) and the bytes after it. Throws when there
// is no header line, or it is not JSON.
export function decodeMessage(message: Uint8Array): { header: unknown; body: Uint8Array } {
  const headerEnd = message.subarray(0, MAX_HEADER_BYTES).indexOf(NEWLINE);
  if (headerEnd === -1) {
    throw new Error('the message has no header line, or too long a one');
  }
  const headerText = new TextDecoder('utf-8', { fatal: true }).decode(message.subarray(0, headerEnd));
  return { header: JSON.parse(headerText), body: message.subarray(headerEnd + 1) };
}
