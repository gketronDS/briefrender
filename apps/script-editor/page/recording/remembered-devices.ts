// The microphone and the camera that a person chose, kept in the browser for the next time. A browser
// may refuse to store anything. Then its own choice counts.
import type { Device } from './voice-recorder.ts';

export interface RememberedDevices {
  // Empty when none was chosen.
  read(device: Device): string;
  write(device: Device, id: string): void;
}

const KEYS: Record<Device, string> = { microphone: 'teleprompter-microphone', camera: 'teleprompter-camera' };

// `openStorage` is a function because even asking a browser for its localStorage can throw.
export function makeRememberedDevices(openStorage: () => Pick<Storage, 'getItem' | 'setItem'>): RememberedDevices {
  return {
    read: (device) => {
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
      try {
        openStorage().setItem(KEYS[device], id);
      } catch {
        // It is asked for again next time.
      }
    },
  };
}
