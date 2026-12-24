CREATE TABLE workspaces (
  id uuid PRIMARY KEY,
  name text NOT NULL CHECK (name <> ''),
  created_at timestamptz NOT NULL
);
-- B1 has no sign-in. Everything belongs to this one workspace until B2.
INSERT INTO workspaces (id, name, created_at)
VALUES ('00000000-0000-4000-8000-000000000001', 'Local workspace', now());

CREATE TABLE projects (
  workspace_id uuid NOT NULL REFERENCES workspaces (id),
  id uuid NOT NULL,
  name text NOT NULL CHECK (char_length(name) BETWEEN 1 AND 200),
  head_version integer NOT NULL CHECK (head_version >= 1),
  created_at timestamptz NOT NULL,
  updated_at timestamptz NOT NULL,
  PRIMARY KEY (workspace_id, id)
);

CREATE TABLE objects (
  workspace_id uuid NOT NULL REFERENCES workspaces (id),
  sha256 text NOT NULL CHECK (sha256 ~ '^[0-9a-f]{64}$'),
  size_bytes bigint NOT NULL CHECK (size_bytes >= 0),
  media_type text NOT NULL,
  object_key text NOT NULL UNIQUE CHECK (position('://' in object_key) = 0),
  created_at timestamptz NOT NULL,
  PRIMARY KEY (workspace_id, sha256)
);

CREATE TABLE decks (
  workspace_id uuid NOT NULL,
  project_id uuid NOT NULL,
  sha256 text NOT NULL CHECK (sha256 ~ '^[0-9a-f]{64}$'),  -- of body, as text
  deck_id text NOT NULL,
  body json NOT NULL,                                      -- json, not jsonb: keeps key order
  created_at timestamptz NOT NULL,
  PRIMARY KEY (workspace_id, project_id, sha256),
  FOREIGN KEY (workspace_id, project_id) REFERENCES projects (workspace_id, id)
);

CREATE TABLE deck_files (
  workspace_id uuid NOT NULL,
  project_id uuid NOT NULL,
  deck_sha256 text NOT NULL,
  path text NOT NULL,                                      -- 'assets/<sha256>.png'
  object_sha256 text NOT NULL,
  PRIMARY KEY (workspace_id, project_id, deck_sha256, path),
  FOREIGN KEY (workspace_id, project_id, deck_sha256) REFERENCES decks (workspace_id, project_id, sha256),
  FOREIGN KEY (workspace_id, object_sha256) REFERENCES objects (workspace_id, sha256)
);

CREATE TABLE project_versions (
  workspace_id uuid NOT NULL,
  project_id uuid NOT NULL,
  number integer NOT NULL CHECK (number >= 1),
  id uuid NOT NULL UNIQUE,                                 -- what a save is checked against
  reason text NOT NULL CHECK (reason IN ('created', 'saved', 'edited')),
  deck_sha256 text NOT NULL,
  plan_sha256 text CHECK (plan_sha256 ~ '^[0-9a-f]{64}$'),
  plan_revision integer,
  plan_body json,
  edit_request json,                                       -- the operations, when reason is 'edited'
  changed_paths text[] NOT NULL,
  actor text NOT NULL,
  created_at timestamptz NOT NULL,
  PRIMARY KEY (workspace_id, project_id, number),
  FOREIGN KEY (workspace_id, project_id, deck_sha256) REFERENCES decks (workspace_id, project_id, sha256),
  CHECK ((plan_body IS NULL) = (plan_sha256 IS NULL)),
  CHECK ((plan_body IS NULL) = (plan_revision IS NULL)),
  CHECK ((edit_request IS NOT NULL) = (reason = 'edited'))
);

-- The newest version must exist. Checked at COMMIT, because a project and its
-- first version are inserted one after the other in the same transaction.
ALTER TABLE projects ADD CONSTRAINT projects_head_exists
  FOREIGN KEY (workspace_id, id, head_version)
  REFERENCES project_versions (workspace_id, project_id, number)
  DEFERRABLE INITIALLY DEFERRED;

CREATE TABLE mutation_receipts (
  workspace_id uuid NOT NULL,
  mutation_id text NOT NULL CHECK (char_length(mutation_id) BETWEEN 1 AND 200),
  operation text NOT NULL,
  request_sha256 text NOT NULL,
  project_id uuid NOT NULL,
  result json NOT NULL,
  created_at timestamptz NOT NULL,
  CONSTRAINT mutation_receipts_pkey PRIMARY KEY (workspace_id, mutation_id),
  FOREIGN KEY (workspace_id, project_id) REFERENCES projects (workspace_id, id)
);

-- Saved history is never rewritten. Deleting is not blocked here: F4 will need it.
CREATE FUNCTION refuse_update() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'rows in % never change once written', TG_TABLE_NAME;
END
$$;
CREATE TRIGGER never_changes BEFORE UPDATE ON objects FOR EACH ROW EXECUTE FUNCTION refuse_update();
CREATE TRIGGER never_changes BEFORE UPDATE ON decks FOR EACH ROW EXECUTE FUNCTION refuse_update();
CREATE TRIGGER never_changes BEFORE UPDATE ON deck_files FOR EACH ROW EXECUTE FUNCTION refuse_update();
CREATE TRIGGER never_changes BEFORE UPDATE ON project_versions FOR EACH ROW EXECUTE FUNCTION refuse_update();
CREATE TRIGGER never_changes BEFORE UPDATE ON mutation_receipts FOR EACH ROW EXECUTE FUNCTION refuse_update();
