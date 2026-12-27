-- Which PowerPoint file a deck was read from. Null when it was not read from one, and for a deck
-- that was saved before this column existed.
ALTER TABLE decks ADD COLUMN source_sha256 text CHECK (source_sha256 ~ '^[0-9a-f]{64}$');

-- The file a project's deck was read from, kept for download. It has a table of its own, so that
-- opening, editing and playing a project never meet it. A project may have more than one row: a
-- later version can hold a deck that was read from another file. "The original" of a project is
-- the one that the deck of its newest version names in source_sha256.
CREATE TABLE project_originals (
  workspace_id uuid NOT NULL,
  project_id uuid NOT NULL,
  object_sha256 text NOT NULL,
  -- The name it had when it was uploaded. For showing and downloading, never for finding the file.
  file_name text NOT NULL CHECK (char_length(file_name) BETWEEN 1 AND 255),
  created_at timestamptz NOT NULL,
  PRIMARY KEY (workspace_id, project_id, object_sha256),
  FOREIGN KEY (workspace_id, project_id) REFERENCES projects (workspace_id, id),
  FOREIGN KEY (workspace_id, object_sha256) REFERENCES objects (workspace_id, sha256)
);
CREATE TRIGGER never_changes BEFORE UPDATE ON project_originals FOR EACH ROW EXECUTE FUNCTION refuse_update();
