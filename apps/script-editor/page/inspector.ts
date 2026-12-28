// The inspector: the panel beside the video, or on a phone the sheet below it, that shows one part
// of the selected scene, or something about the whole video. Every part stays on the page; layout.css hides those that are not open.
import { findElement } from './make-element.ts';

export type InspectorPart = 'visual' | 'narration' | 'captions' | 'voice' | 'download';

const TITLES: Record<InspectorPart, string> = { visual: 'Visual', narration: 'Narration', captions: 'Captions', voice: 'Voice', download: 'Download your video' };

export interface Inspector {
  open(part: InspectorPart): void;
  // Stops the sound of audio that is no longer on the screen: nobody could turn it off.
  stopHiddenSound(): void;
}

export function makeInspector(onChange: (isOpen: boolean) => void): Inspector {
  const panel = findElement('inspector', HTMLElement);
  const title = findElement('inspector-title', HTMLElement);
  const stage = findElement('player', HTMLElement);
  const tools: Record<Exclude<InspectorPart, 'voice'>, HTMLButtonElement> = {
    visual: findElement('tool-visual', HTMLButtonElement),
    narration: findElement('tool-narration', HTMLButtonElement),
    captions: findElement('tool-captions', HTMLButtonElement),
    download: findElement('open-download', HTMLButtonElement),
  };
  let openPart: InspectorPart | null = null;

  // The voice is opened from inside the narration, so its tool is that one.
  function toolOf(part: InspectorPart): HTMLButtonElement {
    return tools[part === 'voice' ? 'narration' : part];
  }

  function showPressedTool(): void {
    const pressed = openPart === null ? null : toolOf(openPart);
    Object.values(tools).forEach((tool) => tool.setAttribute('aria-expanded', String(tool === pressed)));
  }

  function open(part: InspectorPart): void {
    openPart = part;
    panel.dataset.part = part;
    title.textContent = TITLES[part];
    panel.hidden = false;
    panel.scrollTop = 0;
    showPressedTool();
    onChange(true);
    title.focus({ preventScroll: true });
    // The sheet of a phone leaves room for the picture at the top of the screen, so it goes there.
    if (getComputedStyle(panel).position === 'fixed') {
      stage.scrollIntoView({ block: 'start' });
    }
  }

  function close(): void {
    if (openPart === null) {
      return;
    }
    const tool = toolOf(openPart);
    openPart = null;
    // Before the panel is hidden, so that a text box in it is left in the usual way.
    tool.focus({ preventScroll: true });
    panel.hidden = true;
    showPressedTool();
    onChange(false);
  }

  function pressTool(part: InspectorPart): void {
    if (openPart === part) {
      close();
    } else {
      open(part);
    }
  }

  tools.visual.addEventListener('click', () => pressTool('visual'));
  tools.narration.addEventListener('click', () => pressTool('narration'));
  tools.captions.addEventListener('click', () => pressTool('captions'));
  tools.download.addEventListener('click', () => pressTool('download'));
  findElement('inspector-close', HTMLButtonElement).addEventListener('click', close);
  findElement('voice-back', HTMLButtonElement).addEventListener('click', () => open('narration'));
  document.addEventListener('keydown', (event) => {
    // An Escape that ends the choice of a letter in another script is not meant for the inspector, nor
    // is one still held down after it closed the teleprompter.
    if (event.key === 'Escape' && !event.repeat && !event.isComposing && !event.defaultPrevented) {
      close();
    }
  });
  showPressedTool();

  function stopHiddenSound(): void {
    for (const audio of panel.querySelectorAll('audio')) {
      if (!audio.paused && !audio.checkVisibility()) {
        audio.pause();
      }
    }
  }
  return { open, stopHiddenSound };
}
