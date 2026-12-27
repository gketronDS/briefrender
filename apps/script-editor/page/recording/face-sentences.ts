// What the page says about the speaker's face outside the teleprompter. Sentences only.
import type { SceneView, TakeView } from '../../script-types.ts';

// For as long as the player at the top of the page does not draw the face: take this sentence out
// when it does.
export const FACE_NOT_IN_PLAYER = 'The preview on this page does not show your face yet; the video that “render” makes does.';

export interface UseChoice {
  text: string;
  showFace: boolean;
}

type SceneForChoices = Pick<SceneView, 'canRecord' | 'face'> & { audio: Pick<SceneView['audio'], 'state'> };

// The buttons of a take: only those that would change something.
export function useChoices({ canRecord, face, audio }: SceneForChoices, take: TakeView): UseChoice[] {
  if (!canRecord) {
    return [];
  }
  // A take in use that was made for earlier words can be used again: for the words as they are now.
  const isUsedAlready = take.inUse && audio.state !== 'outdated';
  const ending = take.forTheseWords || isUsedAlready ? '' : ' although the words have changed';
  if (take.video === null) {
    return isUsedAlready ? [] : [{ text: `Use this take${ending}`, showFace: false }];
  }
  const withFace = { text: `Use with my face${ending}`, showFace: true };
  const voiceOnly = { text: `Use voice only${ending}`, showFace: false };
  if (!isUsedAlready) {
    return [withFace, voiceOnly];
  }
  return [face === 'shown' ? voiceOnly : withFace];
}

// `problem`: why presenter.json cannot be used as it is. Null for a scene that has nothing to do with
// a face.
export function faceSentence({ face, takes }: Pick<SceneView, 'face' | 'takes'>, problem: string | null): string | null {
  if (face === 'shown') {
    return 'The video shows your face in this scene.';
  }
  if (face === 'other_audio') {
    return 'Your face is not shown in this scene: it has another sound now than the one that was recorded with your face, and the lips would not match.';
  }
  if (!takes.some((take) => take.video !== null)) {
    return null;
  }
  const usedTake = takes.find((take) => take.inUse);
  if (usedTake === undefined || usedTake.video === null) {
    return 'Your face is not shown in this scene: no take with your face is in use.';
  }
  return problem === null
    ? 'Your face is not shown in this scene: only the voice of the take is used.'
    : 'Your face is not shown in this scene. See the problem under “Your face in the video”.';
}

// For the status line. `notes` are the server's.
export function takeInUseSentence(view: { scenes: Pick<SceneView, 'id' | 'face' | 'takes'>[] }, sceneId: string, takeNumber: number, notes: string[]): string {
  const scene = view.scenes.find(({ id }) => id === sceneId);
  const take = scene?.takes.find(({ number }) => number === takeNumber);
  const hasPicture = take !== undefined && take.video !== null;
  const faceWords = scene?.face === 'shown' ? ', and your face is shown' : ', without your face';
  return [`Take ${takeNumber} is the audio of its scene now${hasPicture ? faceWords : ''}.`, ...notes].join(' ');
}
