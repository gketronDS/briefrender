// The one way an address is written here, so that two spellings of it are compared as one.
import { CANNOT_BE_STORED } from '../projects/names.ts';

const LONGEST_ADDRESS = 320;
// Only what every address has. Whether it exists, only a mail to it can tell.
const ADDRESS_SHAPE = /^[^\s@<>"]+@[^\s@<>"]+\.[^\s@<>"]+$/;

// Null for what is no address. Only A to Z become small: toLowerCase() also turns a few foreign signs
// into plain letters, and two different addresses would then count as one.
export function readEmailAddress(text: string): string | null {
  const address = text.trim().replace(/[A-Z]/g, (letter) => letter.toLowerCase());
  const fits = address.length <= LONGEST_ADDRESS && ADDRESS_SHAPE.test(address) && !CANNOT_BE_STORED.test(address);
  return fits ? address : null;
}
