// What the page says about the speaker's face outside the teleprompter. Sentences only.
import type { SceneView, TakeView } from '../../script-types.ts';

export interface UseChoice {
  text: string;
  showFace: boolean;
}

type SceneForSentence = Pick<SceneView, 'face' | 'takes'> & { isAudioOutdated: boolean };
type SceneForChoices = Pick<SceneView, 'canRecord' | 'face'> & { isAudioOutdated: boolean };

// The buttons of a take: only those that would change something.
export function useChoices({ canRecord, face, isAudioOutdated }: SceneForChoices, take: TakeView): UseChoice[] {
  if (!canRecord) {
    return [];
  }
  // A take in use that was made for earlier words can be used again: for the words as they are now.
  const isUsedAlready = take.inUse && !isAudioOutdated;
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
export function faceSentence({ face, takes, isAudioOutdated }: SceneForSentence, problem: string | null): string | null {
  if (face === 'shown' && isAudioOutdated) {
    // The face still belongs to the sound, but `render` refuses the sound, and the player leaves out both.
    return 'Your face is not shown in this scene: the recording was made for earlier words, and the video cannot use it.';
  }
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
