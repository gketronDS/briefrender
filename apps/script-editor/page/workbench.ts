// Joins the strip, the tools, the inspector and the scene blocks: all of them show one selected scene.
import type { RenderManifest } from '../../../packages/contracts/src/render-manifest.ts';
import type { ScriptView } from '../script-types.ts';
import { makeInspector } from './inspector.ts';
import { findElement } from './make-element.ts';
import { showSceneCaptions } from './scene-captions.ts';
import type { SceneList } from './scene-list.ts';
import { makeSceneSelection } from './scene-selection.ts';
import { makeSceneStrip } from './scene-strip.ts';

export interface Workbench {
  // After the scene list has shown the same plan.
  showPlan(view: ScriptView): void;
  // Called whenever text was typed or saved, or a scene that is gone left the page.
  refresh(): void;
  // The player shows this scene of this video now. Both are null when there is no video.
  showPlace(manifest: RenderManifest | null, sceneId: string | null): void;
  openVoice(): void;
  // As a press on the card of this scene. False when the plan has no such scene.
  select(sceneId: string): boolean;
}

export function makeWorkbench(sceneList: SceneList, goToScene: (sceneId: string) => void): Workbench {
  const sceneTitle = findElement('scene-title', HTMLElement);
  const selection = makeSceneSelection();
  const inspector = makeInspector((isOpen) => {
    selection.hold(isOpen);
    refresh();
  });
  const strip = makeSceneStrip(pressScene);
  let view: ScriptView | null = null;
  let manifest: RenderManifest | null = null;
  // The captions are built again only for another scene or another video.
  let shownCaptions: { manifest: RenderManifest | null; sceneId: string } | null = null;

  function pressScene(sceneId: string): void {
    selection.press(sceneId);
    goToScene(sceneId);
    refresh();
  }

  function showCaptions(sceneId: string): void {
    if (shownCaptions?.manifest !== manifest || shownCaptions.sceneId !== sceneId) {
      showSceneCaptions(manifest, sceneId);
      shownCaptions = { manifest, sceneId };
    }
  }

  function refresh(): void {
    if (view === null) {
      return;
    }
    if (!sceneList.hasGoneBlock()) {
      selection.leaveGone();
    }
    const selectedId = selection.selectedId();
    sceneTitle.textContent = sceneList.showOnly(selectedId);
    strip.show({
      scenes: view.scenes,
      selectedId,
      otherShownId: selection.otherShownId(),
      unsavedIds: sceneList.unsavedBlocks().map((block) => block.id),
      changedElsewhereIds: sceneList.unsavedBlocks().filter((block) => block.hidesOtherWords()).map((block) => block.id),
    });
    showCaptions(selectedId ?? '');
    inspector.stopHiddenSound();
  }

  return {
    refresh,
    showPlan: (newView) => {
      view = newView;
      selection.showPlan(newView.scenes.map((scene) => scene.id));
      refresh();
    },
    showPlace: (newManifest, sceneId) => {
      manifest = newManifest;
      selection.showPlace(sceneId);
      refresh();
    },
    openVoice: () => inspector.open('voice'),
    select: (sceneId) => {
      const isInPlan = view?.scenes.some((scene) => scene.id === sceneId) ?? false;
      if (isInPlan) {
        pressScene(sceneId);
      }
      return isInPlan;
    },
  };
}
