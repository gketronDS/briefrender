// The speed and the text size of the teleprompter: what the person chooses, shown on the controls
// and remembered for the next time.
import { PACE_STEP, fittingPace } from './reading-pace.ts';
import { onClick } from './teleprompter-controls.ts';
import type { TeleprompterControls } from './teleprompter-controls.ts';
import { LARGEST_TEXT_SIZE, makeTeleprompterSettings } from './teleprompter-settings.ts';

export interface ReadingOptions {
  // Before the dialog opens. The pace of the plan counts until the person has chosen another.
  show(planWordsPerSecond: number): void;
  wordsPerMinute(): number;
  faster(): void;
  slower(): void;
}

interface OptionListener {
  onSpeed(wordsPerMinute: number): void;
  onTextSize(size: number): void;
}

export function makeReadingOptions(controls: TeleprompterControls, listener: OptionListener): ReadingOptions {
  const settings = makeTeleprompterSettings(() => window.localStorage);
  let wordsPerMinute = 0;

  function changeSpeed(newPace: number): void {
    wordsPerMinute = fittingPace(newPace);
    settings.setWordsPerMinute(wordsPerMinute);
    controls.showSpeed(wordsPerMinute);
    listener.onSpeed(wordsPerMinute);
  }

  function changeTextSize(step: -1 | 1): void {
    const size = Math.min(Math.max(settings.textSize() + step, 1), LARGEST_TEXT_SIZE);
    settings.setTextSize(size);
    controls.showTextSize(size);
    listener.onTextSize(size);
  }

  const faster = () => changeSpeed(wordsPerMinute + PACE_STEP);
  const slower = () => changeSpeed(wordsPerMinute - PACE_STEP);
  onClick(controls.faster, faster);
  onClick(controls.slower, slower);
  controls.slider.addEventListener('input', () => changeSpeed(Number(controls.slider.value)));
  onClick(controls.smaller, () => changeTextSize(-1));
  onClick(controls.larger, () => changeTextSize(1));

  return {
    show: (planWordsPerSecond) => {
      wordsPerMinute = settings.wordsPerMinute(planWordsPerSecond);
      controls.showSpeed(wordsPerMinute);
      controls.showTextSize(settings.textSize());
      listener.onTextSize(settings.textSize());
    },
    wordsPerMinute: () => wordsPerMinute,
    faster,
    slower,
  };
}
