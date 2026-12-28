// The whole first stage for any file that can be read: its bytes -> a Deck, with its pictures in
// `<outputDir>/assets/`. A refused file throws a DeckReadError before anything is written there.
//
// This is the only door to the readers, so that they can be run together inside a container. They
// use nothing but the bytes given, temporary files, and programs found on PATH.
import { storeAsset } from './pptx/assets.ts';
import { buildNotebookDeck } from './notebook/build-notebook-deck.ts';
import { decomposePdf } from './pdf/decompose-pdf.ts';
import { decomposePptx } from './decompose-pptx.ts';
import type { DecomposeResult } from './decompose-pptx.ts';
import { DeckReadError } from './errors.ts';
import { sniffDeckFormat } from './sniff.ts';

export interface DecomposeFileOptions {
  outputDir: string;
  // Default true. False leaves out the picture of each slide or page. A notebook has none.
  renderSlideImages?: boolean;
}

export async function decomposeFile(bytes: Uint8Array, filename: string, options: DecomposeFileOptions): Promise<DecomposeResult> {
  switch (await sniffDeckFormat(bytes, filename)) {
    case 'pptx':
      return decomposePptx(bytes, filename, options);
    case 'pdf':
      return decomposePdf(bytes, filename, options);
    case 'ipynb': {
      const { deck, pictures } = buildNotebookDeck(bytes, filename);
      for (const picture of pictures) {
        await storeAsset(options.outputDir, picture.png, 'image/png');
      }
      return { deck, slideImages: { status: 'skipped' } };
    }
    case null:
      throw new DeckReadError('unknown_format', 'it is not a PowerPoint deck (.pptx), a PDF or a Jupyter notebook (.ipynb)');
  }
}
