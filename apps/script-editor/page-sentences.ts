// The page runs the code of the `edit`, `check` and `voice` commands and shows what they say. They
// speak to a person at a terminal: of options, of running a command again, and of scenes by their
// id. This file says the same in the words of the page. A sentence it does not know stays as it is.
import { LONG_TEXT, printableLine, quoted } from '../../packages/contracts/src/printable-text.ts';

const PAGE_ADVICE: [commandSays: string, pageSays: string][] = [
  ['Run without --confirm-cost and confirm the digest it prints.', 'Use “Show scenes and cost” again.'],
  ['run the command again without --confirm-cost to see what is left', 'use “Show scenes and cost” again to see what is left'],
  ['run the voice command again, or render with --no-voice', 'use “Remake voice” under “Narration”'],
  ['run the command again', 'use “Show scenes and cost” again'],
  ['render with --no-voice, or ', ''],
  ['run voice again', 'record it again or use “Remake voice” under “Narration”'],
  // A recording made on the page is used at once.
  [' (for a file that you put in voice/ yourself, then run voice --driver files)', ''],
  ['use its take again in the script editor', 'use its take again under “Narration”'],
  ['run check again', 'use “Check” again'],
];

// A text in quotes, as `quoted` writes it, and a list of them.
const QUOTED = '"(?:[^"\\\\]|\\\\.)*"';
const SCENE_LIST = new RegExp(`([Ss])cene (${QUOTED}(?:, ${QUOTED})*)`, 'g');
const LIST_ROW = new RegExp(`^  (${QUOTED})  `);
// The check lists scenes as '2 scenes (a, b)' and '2 scenes that cite evidence (a, b)'. Other brackets
// are left alone: with a scene called 's', '4 request(s)' would name a scene.
const LIST_IN_BRACKETS = /\b(scenes?|evidence) \(([^()]+)\)/g;

// Without the first letter, which is a capital at the start of a sentence.
function afterTheS(numbers: number[]): string {
  return numbers.length === 1 ? `cene ${numbers[0]}` : `cenes ${numbers.slice(0, -1).join(', ')} and ${numbers.at(-1)}`;
}

export function sentencesForPage(sceneIds: string[]): (line: string) => string {
  // Under each way in which the commands write an id.
  const numbers = new Map<string, number>();
  sceneIds.forEach((id, index) => {
    for (const written of [quoted(id), quoted(id, LONG_TEXT), printableLine(id)]) {
      numbers.set(written, index + 1);
    }
  });

  // Null unless every one is a scene.
  function numbersOf(ids: string[]): number[] | null {
    const found = ids.map((id) => numbers.get(id));
    return found.every((number) => number !== undefined) ? found : null;
  }

  function sceneListForPage(whole: string, letter: string, list: string): string {
    const found = numbersOf(list.match(new RegExp(QUOTED, 'g')) ?? []);
    return found === null ? whole : `${letter}${afterTheS(found)}`;
  }

  return (line) => {
    const withNumbers = line
      .replace(SCENE_LIST, sceneListForPage)
      .replace(LIST_ROW, (whole, id: string) => (numbers.has(id) ? `  Scene ${numbers.get(id)}: ` : whole))
      .replace(LIST_IN_BRACKETS, (whole, before: string, list: string) => {
        const found = numbersOf(list.split(', '));
        return found === null ? whole : `${before} (s${afterTheS(found)})`;
      })
      .replace(/^Op \d+: /, '');
    return PAGE_ADVICE.reduce((text, [commandSays, pageSays]) => text.replace(commandSays, pageSays), withNumbers);
  };
}

const RENDERED_FILE_NOTE = /^(\S+) was made from revision \d+ of the plan; run render again\.$/;

// `edit` names each file that `render` made from the earlier plan. The page offers only the video.
export function notesForPage(notes: string[]): string[] {
  return notes.flatMap((note) => {
    const file = RENDERED_FILE_NOTE.exec(note)?.[1];
    if (file === undefined) {
      return [note];
    }
    return file === 'video.mp4' ? ['The video file is older than these words. To get a new one, prepare it again under “Download”.'] : [];
  });
}
