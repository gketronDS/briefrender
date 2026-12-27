// Finds a command in a migration file that would begin or end a transaction. The runner puts
// each file in a transaction of its own; a COMMIT inside the file would end that one early, and
// a later failure would then leave tables behind although the file counts as not applied.

const TRANSACTION_COMMANDS = ['BEGIN', 'START', 'COMMIT', 'END', 'ROLLBACK', 'ABORT', 'SAVEPOINT', 'RELEASE', 'PREPARE TRANSACTION'];

// Text in which a semicolon or a command means nothing to PostgreSQL: comments, strings, quoted
// names, and $$ ... $$, which holds the body of a function with a BEGIN and END of its own.
const TEXT_TO_SKIP = new RegExp([
  /--[^\n]*/,
  /\/\*[\s\S]*?\*\//,
  /\b[eE]'(?:[^'\\]|\\[\s\S]|'')*'/,
  /'(?:[^']|'')*'/,
  /"(?:[^"]|"")*"/,
  /\$(?<tag>\w*)\$[\s\S]*?\$\k<tag>\$/,
].map((part) => part.source).join('|'), 'g');

// The first such command, in capitals, or null. It errs on the safe side: a function body
// written as BEGIN ATOMIC ... END without $$ is reported too.
export function findTransactionCommand(sql: string): string | null {
  // A space keeps the words on both sides of a comment apart.
  const statements = sql.replace(TEXT_TO_SKIP, ' ').split(';');
  for (const statement of statements) {
    const words = statement.trim().toUpperCase().split(/\s+/);
    const command = TRANSACTION_COMMANDS.find((name) => name === words.slice(0, name.split(' ').length).join(' '));
    if (command !== undefined) {
      return command;
    }
  }
  return null;
}
