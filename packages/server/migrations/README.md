# Migrations

Numbered SQL files that build the database for saved projects, applied in order and once each.

- Name a file `NNNN_words.sql`, with the next number and only `a-z`, `0-9` and `_`.
- Never edit a file after it is merged. Databases remember its hash, and an edited file is refused. Add a new file instead.
- Do not write `BEGIN`, `COMMIT`, `ROLLBACK` or another command that begins or ends a transaction. Each file runs in a transaction of its own, so that a file that fails leaves nothing behind. A file with such a command is refused before anything runs. `BEGIN` and `END` inside a function body between `$$` are fine.
