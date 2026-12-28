// Where the speaker's face goes in the whole video, and how large it is: the names of the choices and
// what is shown. No browser objects.
import type { PresenterView, TakeView } from '../../script-types.ts';

export type FaceLook = Pick<PresenterView, 'corner' | 'size'>;

export const CORNER_NAMES: Record<FaceLook['corner'], string> = {
  bottom_right: 'Bottom right',
  bottom_left: 'Bottom left',
  top_right: 'Top right',
  top_left: 'Top left',
};
export const SIZE_NAMES: Record<FaceLook['size'], string> = { small: 'Small', medium: 'Medium', large: 'Large' };

export function hasFaceTake(scenes: { takes: Pick<TakeView, 'video'>[] }[]): boolean {
  return scenes.some(({ takes }) => takes.some((take) => take.video !== null));
}

export function isSameLook(one: FaceLook | null, other: FaceLook | null): boolean {
  return one?.corner === other?.corner && one?.size === other?.size;
}

// The page is shown anew after every save, also of something else. `chosen` and `savedBefore` are null
// the first time. `sent` is what this page has sent to be saved, if anything: the person may have
// chosen something else since.
export function choiceAfterUpdate(chosen: FaceLook | null, savedBefore: FaceLook | null, sent: FaceLook | null, savedNow: FaceLook): FaceLook {
  const isKnownHere = isSameLook(savedNow, savedBefore) || isSameLook(savedNow, sent);
  return chosen !== null && isKnownHere ? chosen : { corner: savedNow.corner, size: savedNow.size };
}
