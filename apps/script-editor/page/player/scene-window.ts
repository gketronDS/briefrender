// The scenes whose pictures and sound are decoded now: the player asks for the one it shows and the
// next one. A decoded slide and its sound take tens of megabytes, so no other scene is held.

export type HeldScene<Media> = { state: 'loading' } | { state: 'ready'; media: Media } | { state: 'failed'; problem: string };

export interface SceneWindow<Media> {
  // Holds exactly these scenes: starts to load the new ones, stops and drops every other.
  keep(sceneIndexes: number[]): void;
  at(sceneIndex: number): HeldScene<Media>;
  // The next `keep` then loads them again.
  forgetFailed(): void;
}

// `load` rejects with an Error whose message can be shown. `onSettled` is called when a scene that
// is still held has loaded or failed.
export function makeSceneWindow<Media>(load: (sceneIndex: number, signal: AbortSignal) => Promise<Media>, onSettled: () => void): SceneWindow<Media> {
  const held = new Map<number, { scene: HeldScene<Media>; loading: AbortController }>();

  function start(sceneIndex: number): void {
    const entry = { scene: { state: 'loading' } as HeldScene<Media>, loading: new AbortController() };
    held.set(sceneIndex, entry);
    function settle(scene: HeldScene<Media>): void {
      // Dropped meanwhile, perhaps even loaded again: this answer is too late.
      if (held.get(sceneIndex) !== entry) {
        return;
      }
      entry.scene = scene;
      onSettled();
    }
    load(sceneIndex, entry.loading.signal).then(
      (media) => settle({ state: 'ready', media }),
      (error: unknown) => settle({ state: 'failed', problem: error instanceof Error ? error.message : String(error) }),
    );
  }

  return {
    keep: (sceneIndexes) => {
      for (const [sceneIndex, entry] of held) {
        if (!sceneIndexes.includes(sceneIndex)) {
          held.delete(sceneIndex);
          entry.loading.abort();
        }
      }
      sceneIndexes.filter((sceneIndex) => !held.has(sceneIndex)).forEach(start);
    },
    at: (sceneIndex) => held.get(sceneIndex)?.scene ?? { state: 'loading' },
    forgetFailed: () => {
      for (const [sceneIndex, entry] of held) {
        if (entry.scene.state === 'failed') {
          held.delete(sceneIndex);
        }
      }
    },
  };
}
