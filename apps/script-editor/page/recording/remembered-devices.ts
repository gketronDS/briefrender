// The microphone and the camera that a person chose from the list, kept in the browser for the next
// time. A browser may refuse to store anything. Then the choice holds as long as the page is open.
import type { Device } from './voice-recorder.ts';

export interface RememberedDevices {
  // Empty when none was chosen.
  read(device: Device): string;
  write(device: Device, id: string): void;
}

const KEYS: Record<Device, string> = { microphone: 'teleprompter-microphone', camera: 'teleprompter-camera' };

// `openStorage` is a function because even asking a browser for its localStorage can throw.
export function makeRememberedDevices(openStorage: () => Pick<Storage, 'getItem' | 'setItem'>): RememberedDevices {
  const chosenHere = new Map<Device, string>();
  return {
    read: (device) => {
      const chosen = chosenHere.get(device);
      if (chosen !== undefined) {
        return chosen;
      }
      try {
        return openStorage().getItem(KEYS[device]) ?? '';
      } catch {
        return '';
      }
    },
    write: (device, id) => {
      if (id === '') {
        return;
      }
      chosenHere.set(device, id);
      try {
        openStorage().setItem(KEYS[device], id);
      } catch {
        // It is asked for again next time.
      }
    },
  };
}
