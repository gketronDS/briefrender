import { printableSentence } from '../../../packages/contracts/src/printable-text.ts';

// What the editor says about a file, ready to be shown. The person sees which video it is; the whole
// path of its folder would only hide the reason.
export function sentenceWithoutFolder(message: string, folder: string): string {
  return printableSentence(message.replaceAll(`${folder}/`, '').replaceAll(folder, 'the folder of the video'));
}
