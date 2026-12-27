// The one place a free string enters the filter graph: a file path (the font, a text file).
// Narration and watermark text never enter the graph; they are read from files.
//
// FFmpeg parses a graph twice. The graph level splits filters on ',' and ';' and reads labels
// in '[...]', with '\' escaping; then each filter's option level splits on ':' and honours
// '...' quoting. So the path is first quoted for the option level (a "'" inside becomes '\''),
// then every character special at the graph level is escaped with a backslash.
const GRAPH_LEVEL_SPECIAL = new Set(['\\', "'", '[', ']', ',', ';']);

export function escapeFilterPath(path: string): string {
  // A line break cannot be escaped in a graph file, and NUL cannot be in a path; such a path
  // is a programming error, not something to pass on.
  if (path.includes('\n') || path.includes('\r') || path.includes('\0')) {
    throw new Error(`a filter path cannot hold a line break or NUL: ${JSON.stringify(path)}`);
  }
  const optionLevel = `'${path.replaceAll("'", "'\\''")}'`;
  let graphLevel = '';
  for (const character of optionLevel) {
    graphLevel += GRAPH_LEVEL_SPECIAL.has(character) ? `\\${character}` : character;
  }
  return graphLevel;
}
