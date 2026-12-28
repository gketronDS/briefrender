// The bytes of a text file or web page as text. Most are UTF-8; older ones say what they are, or
// are taken for Windows-1252, which most older Western texts use and which can read any byte.

// The signs that Windows-1252 has at 128 to 159, in their order. It has none at the five places
// written as '\x81' and so on. The table is ours because some releases of Node 22 read these bytes
// as invisible control characters, which would lose every dash and curly quote of an old text.
const WINDOWS_SIGNS = '€\x81‚ƒ„…†‡ˆ‰Š‹Œ\x8dŽ\x8f\x90‘’“”•–—˜™š›œ\x9džŸ';
const FIRST_WINDOWS_SIGN = 0x80;

// `declared` is what the site or the page says, such as 'iso-8859-1'.
export function decodeText(bytes: Uint8Array, declared?: string): string {
  const fromMark = markedEncoding(bytes);
  if (fromMark !== null) {
    return new TextDecoder(fromMark).decode(bytes);
  }
  if (declared !== undefined) {
    try {
      return decodeAs(declared.trim(), bytes);
    } catch {
      // A name that nobody knows says nothing.
    }
  }
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    return decodeAs('windows-1252', bytes);
  }
}

// Throws a RangeError for a name that nobody knows.
function decodeAs(encoding: string, bytes: Uint8Array): string {
  const decoder = new TextDecoder(encoding);
  const text = decoder.decode(bytes);
  // Pages that say 'iso-8859-1' or 'latin1' mean Windows-1252 too, and the decoder knows that.
  return decoder.encoding === 'windows-1252' ? withWindowsSigns(text) : text;
}

// Turns characters 128 to 159 into the signs that Windows-1252 means by them.
export function withWindowsSigns(text: string): string {
  return text.replace(/[\x80-\x9f]/g, (character) => WINDOWS_SIGNS.charAt(character.charCodeAt(0) - FIRST_WINDOWS_SIGN));
}

// The byte-order mark that some programs write first.
function markedEncoding(bytes: Uint8Array): string | null {
  const [first, second, third] = bytes;
  if (first === 0xef && second === 0xbb && third === 0xbf) return 'utf-8';
  if (first === 0xff && second === 0xfe) return 'utf-16le';
  if (first === 0xfe && second === 0xff) return 'utf-16be';
  return null;
}

// Text never holds a zero character; programs, pictures and archives nearly always do.
export function looksLikeText(bytes: Uint8Array): boolean {
  return markedEncoding(bytes) !== null || !bytes.subarray(0, 65_536).includes(0);
}
