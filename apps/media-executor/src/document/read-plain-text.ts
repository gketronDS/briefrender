// A plain text file -> one block for each paragraph. Nothing in it is taken for a mark.
import type { ReadBlocks } from './blocks.ts';

export function readPlainText(source: string): ReadBlocks {
  const paragraphs = source.replace(/\r\n?/g, '\n').split(/\n[^\S\n]*(?:\n[^\S\n]*)+/);
  return { title: null, blocks: paragraphs.map((text) => ({ kind: 'text', text })), gaps: [] };
}
