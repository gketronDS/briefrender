// The scenes whose pictures and sound are decoded now: the player asks for the one it shows and the
// next one. A decoded slide and its sound take tens of megabytes, so no other scene is held.

export type HeldScene<Media> = { state: 'loading' } | { state: 'ready'; media: Media } | { state: 'failed'; problem: string };

export interface SceneWindow<Media> {
  // Holds exactly these scenes: starts to load the new ones, stops and drops every other.
  keep(sceneIndexes: number[]): void;
  at(sceneIndex: number): HeldScene<Media>;
  // The next `keep` then loads them again.
  forgetFailed(): void;
  // Loads each loaded scene again that `lacksSomething`.
  reload(lacksSomething: (media: Media) => boolean): void;
}

// `load` rejects with an Error whose message can be shown. `onSettled` is called when a scene that
// is still held has loaded or failed. `earlier` is what the scene had before a reload. `signal` ends
// when the scene is dropped, loaded again or has failed, so whatever it holds open can be closed then.
export function makeSceneWindow<Media>(load: (sceneIndex: number, signal: AbortSignal, earlier: Media | null) => Promise<Media>, onSettled: () => void): SceneWindow<Media> {
  const held = new Map<number, { scene: HeldScene<Media>; loading: AbortController }>();

  function drop(sceneIndex: number): void {
    held.get(sceneIndex)?.loading.abort();
    held.delete(sceneIndex);
  }

  function start(sceneIndex: number, earlier: Media | null): void {
    const entry = { scene: { state: 'loading' } as HeldScene<Media>, loading: new AbortController() };
    held.set(sceneIndex, entry);
    function settle(scene: HeldScene<Media>): void {
      // Dropped meanwhile, perhaps even loaded again: this answer is too late.
      if (held.get(sceneIndex) !== entry) {
        return;
      }
      entry.scene = scene;
      if (scene.state === 'failed') {
        entry.loading.abort();
      }
      onSettled();
    }
    load(sceneIndex, entry.loading.signal, earlier).then(
      (media) => settle({ state: 'ready', media }),
      (error: unknown) => settle({ state: 'failed', problem: error instanceof Error ? error.message : String(error) }),
    );
  }

  return {
    keep: (sceneIndexes) => {
      [...held.keys()].filter((sceneIndex) => !sceneIndexes.includes(sceneIndex)).forEach(drop);
      sceneIndexes.filter((sceneIndex) => !held.has(sceneIndex)).forEach((sceneIndex) => start(sceneIndex, null));
    },
    at: (sceneIndex) => held.get(sceneIndex)?.scene ?? { state: 'loading' },
    forgetFailed: () => {
      for (const [sceneIndex, entry] of held) {
        if (entry.scene.state === 'failed') {
          held.delete(sceneIndex);
        }
      }
    },
    reload: (lacksSomething) => {
      for (const [sceneIndex, { scene }] of held) {
        if (scene.state === 'ready' && lacksSomething(scene.media)) {
          drop(sceneIndex);
          // Met again in this loop, but it is loading then.
          start(sceneIndex, scene.media);
        }
      }
    },
  };
}
