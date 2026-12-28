# Migrations

Numbered SQL files that build the database for saved projects, applied in order and once each.

- Name a file `NNNN_words.sql`, with the next number and only `a-z`, `0-9` and `_`.
- Never edit a file after it is merged. (`npm run on` applies only merged files to a developer's own database, so one in review may still change.) Databases remember its hash, and an edited file is refused. Add a new file instead.
- Do not write `BEGIN`, `COMMIT`, `ROLLBACK` or another command that begins or ends a transaction. Each file runs in a transaction of its own, so that a file that fails leaves nothing behind. A file with such a command is refused before anything runs. `BEGIN` and `END` inside a function body between `$$` are fine.
- A migration must keep the code before it working. Add a table, a column that may be null, or an index; do not rename or drop what the code before it still reads or writes. Take such a thing away in a later migration, once no running code uses it.
- A deployment adds at most one new migration. While servers are replaced, the old code runs beside the new code on the changed database. So the code accepts a database that is exactly one migration ahead of it, and refuses one that is two or more ahead.
- Some tables have a trigger `never_changes`, which refuses every `UPDATE`. A migration that must fill in old rows of such a table turns the trigger off and on again inside itself: `ALTER TABLE decks DISABLE TRIGGER never_changes;`, the `UPDATE`, then `ALTER TABLE decks ENABLE TRIGGER never_changes;`. If the file fails, the trigger is on again, because the whole file is undone.
