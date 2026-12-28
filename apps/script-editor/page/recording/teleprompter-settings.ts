// The speed and the text size a person chose, kept in the browser for the next visit. A browser may
// refuse to store anything; the choice then lasts as long as the page.
import { FASTEST_PACE, SLOWEST_PACE, fittingPace } from './reading-pace.ts';

export const LARGEST_TEXT_SIZE = 5;
const FIRST_TEXT_SIZE = 3;
const PACE_KEY = 'teleprompter-words-per-minute';
const SIZE_KEY = 'teleprompter-text-size';

type SettingsStorage = Pick<Storage, 'getItem' | 'setItem'>;

export interface TeleprompterSettings {
  // The pace of the plan, until the person has chosen another.
  wordsPerMinute(planWordsPerSecond: number): number;
  setWordsPerMinute(wordsPerMinute: number): void;
  // From 1 to LARGEST_TEXT_SIZE.
  textSize(): number;
  setTextSize(size: number): void;
}

// `openStorage` is a function because even asking a browser for its localStorage can throw.
export function makeTeleprompterSettings(openStorage: () => SettingsStorage): TeleprompterSettings {
  // Null for anything but a whole number in this range: other programs can write there too.
  function read(key: string, lowest: number, highest: number): number | null {
    try {
      const stored = openStorage().getItem(key) ?? '';
      const value = Number(stored);
      const isUsable = /^\d{1,3}$/.test(stored) && value >= lowest && value <= highest;
      return isUsable ? value : null;
    } catch {
      return null;
    }
  }

  function write(key: string, value: number): void {
    try {
      openStorage().setItem(key, String(value));
    } catch {
      // Nothing is lost but the memory of it: the variables below still hold the choice.
    }
  }

  let chosenPace = read(PACE_KEY, SLOWEST_PACE, FASTEST_PACE);
  let textSize = read(SIZE_KEY, 1, LARGEST_TEXT_SIZE) ?? FIRST_TEXT_SIZE;
  return {
    wordsPerMinute: (planWordsPerSecond) => fittingPace(chosenPace ?? planWordsPerSecond * 60),
    setWordsPerMinute: (wordsPerMinute) => {
      chosenPace = wordsPerMinute;
      write(PACE_KEY, wordsPerMinute);
    },
    textSize: () => textSize,
    setTextSize: (size) => {
      textSize = size;
      write(SIZE_KEY, size);
    },
  };
}
