// Which scene is selected: the one whose words, slide and captions the inspector shows. It knows
// nothing of the browser, so all of it is tested in Node.
export interface SceneSelection {
  // Null only while there is no plan.
  selectedId(): string | null;
  // The scene that the picture shows, when it is not the selected one.
  otherShownId(): string | null;
  // The person chose this scene.
  press(sceneId: string): void;
  // The picture shows this scene now; null when there is no video.
  showPlace(sceneId: string | null): void;
  // While the inspector is open the selection stays, so nobody's text box goes away under them.
  hold(isInspectorOpen: boolean): void;
  // The scenes of the plan, in order. A selected scene that is gone stays selected until `leaveGone`,
  // because a person may still be typing in it.
  showPlan(sceneIds: string[]): void;
  // Goes on from a selected scene that the plan no longer has. Otherwise it does nothing.
  leaveGone(): void;
}

// The scene that now stands where `sceneId` stood: itself, or else the next one that is still there,
// or else the one before it.
function sceneInPlaceOf(sceneId: string | null, earlierIds: string[], idsNow: string[]): string | null {
  const index = earlierIds.findIndex((id) => id === sceneId);
  const fromHere = earlierIds.slice(Math.max(index, 0));
  const before = earlierIds.slice(0, Math.max(index, 0)).reverse();
  return [...fromHere, ...before].find((id) => idsNow.includes(id)) ?? idsNow[0] ?? null;
}

export function makeSceneSelection(): SceneSelection {
  let sceneIds: string[] = [];
  let selectedId: string | null = null;
  // Where to go on from a selected scene that is gone.
  let nextId: string | null = null;
  let placeId: string | null = null;
  let isHeld = false;

  function followPlace(): void {
    // The video on the page can be older than the plan, and show a scene that is gone.
    if (!isHeld && placeId !== null && sceneIds.includes(placeId)) {
      selectedId = placeId;
    }
  }

  return {
    selectedId: () => selectedId,
    otherShownId: () => (placeId === selectedId ? null : placeId),
    press: (sceneId) => (selectedId = sceneId),
    showPlace: (sceneId) => {
      placeId = sceneId;
      followPlace();
    },
    hold: (isInspectorOpen) => {
      isHeld = isInspectorOpen;
      followPlace();
    },
    showPlan: (idsNow) => {
      // When the plan changes again meanwhile, the gone scene is no longer in the earlier plan either.
      const isInEarlierPlan = selectedId !== null && sceneIds.includes(selectedId);
      nextId = sceneInPlaceOf(isInEarlierPlan ? selectedId : nextId, sceneIds, idsNow);
      sceneIds = idsNow;
    },
    leaveGone: () => {
      if (selectedId === null || !sceneIds.includes(selectedId)) {
        selectedId = nextId;
        followPlace();
      }
    },
  };
}
