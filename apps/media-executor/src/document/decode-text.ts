// The bytes of a text file or web page as text. Most are UTF-8; older ones say what they are, or
// are taken for Windows-1252, which most older Western texts use and which can read any byte.

// `declared` is what the site or the page says, such as 'iso-8859-1'.
export function decodeText(bytes: Uint8Array, declared?: string): string {
  const fromMark = markedEncoding(bytes);
  if (fromMark !== null) {
    return new TextDecoder(fromMark).decode(bytes);
  }
  if (declared !== undefined) {
    try {
      return new TextDecoder(declared.trim()).decode(bytes);
    } catch {
      // A name that nobody knows says nothing.
    }
  }
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    return new TextDecoder('windows-1252').decode(bytes);
  }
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
