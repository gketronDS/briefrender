// A plain text file -> one block for each paragraph. Nothing in it is taken for a mark.
import type { Block, ReadBlocks } from './blocks.ts';

export function readPlainText(source: string): ReadBlocks {
  const blocks: Block[] = [];
  let paragraph: string[] = [];
  const endParagraph = (): void => {
    if (paragraph.length > 0) {
      blocks.push({ kind: 'text', text: paragraph.join('\n') });
    }
    paragraph = [];
  };
  for (const line of source.replace(/\r\n?/g, '\n').split('\n')) {
    if (line.trim() === '') {
      endParagraph();
    } else {
      paragraph.push(line);
    }
  }
  endParagraph();
  return { title: null, blocks, gaps: [] };
}
