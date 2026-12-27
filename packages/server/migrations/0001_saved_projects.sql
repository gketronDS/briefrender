CREATE TABLE workspaces (
  id uuid PRIMARY KEY,
  name text NOT NULL CHECK (name <> ''),
  created_at timestamptz NOT NULL
);
-- There is no sign-in yet. Until there is, everything belongs to this one workspace.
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
  object_key text NOT NULL UNIQUE,
  created_at timestamptz NOT NULL,
  PRIMARY KEY (workspace_id, sha256),
  -- A key, never an address, and never a place in another workspace.
  CONSTRAINT objects_key_is_own CHECK (object_key = 'workspaces/' || workspace_id::text || '/objects/' || sha256)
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
  -- 'assets/<sha256>.png'. Always inside assets/, so never empty, absolute, or the name of
  -- another project file such as plan.json; and with no '..' part between slashes of either kind.
  -- The code checks more: no backslash, colon or NUL at all, and no empty or '.' part.
  path text NOT NULL CHECK (path LIKE 'assets/_%' AND path !~ '(^|[/\\])[.][.]([/\\]|$)'),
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
  plan_revision integer CHECK (plan_revision >= 0),
  plan_body json CHECK (json_typeof(plan_body) <> 'null'), -- no plan is SQL NULL, not JSON null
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
  actor text NOT NULL,                                     -- two people may use the same request id
  mutation_id text NOT NULL CHECK (char_length(mutation_id) BETWEEN 1 AND 200),
  operation text NOT NULL,
  request_sha256 text NOT NULL CHECK (request_sha256 <> ''),
  project_id uuid NOT NULL,
  result json NOT NULL,
  created_at timestamptz NOT NULL,
  CONSTRAINT mutation_receipts_pkey PRIMARY KEY (workspace_id, actor, mutation_id),
  FOREIGN KEY (workspace_id, project_id) REFERENCES projects (workspace_id, id)
);

-- The code shows no message of PostgreSQL's, because one can repeat row contents. It passes on
-- the name of the broken rule, so each trigger gives its rule a name, as a constraint has.

-- Saved history is never rewritten. Deleting is not blocked here: deleting a project will need it.
CREATE FUNCTION refuse_update() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'rows in % never change once written', TG_TABLE_NAME USING CONSTRAINT = 'never_changes';
END
$$;
CREATE TRIGGER never_changes BEFORE UPDATE ON objects FOR EACH ROW EXECUTE FUNCTION refuse_update();
CREATE TRIGGER never_changes BEFORE UPDATE ON decks FOR EACH ROW EXECUTE FUNCTION refuse_update();
CREATE TRIGGER never_changes BEFORE UPDATE ON deck_files FOR EACH ROW EXECUTE FUNCTION refuse_update();
CREATE TRIGGER never_changes BEFORE UPDATE ON project_versions FOR EACH ROW EXECUTE FUNCTION refuse_update();
CREATE TRIGGER never_changes BEFORE UPDATE ON mutation_receipts FOR EACH ROW EXECUTE FUNCTION refuse_update();

-- A second line of defence for the version numbers. The database enforces that head_version only
-- stays or goes up by one, that it names a version that exists, and that a new version is number
-- head_version + 1, or number 1 while head_version is 1. It does not enforce the rest: a lone
-- version 1 could be deleted and written again in one transaction, and a version could be added
-- without moving head_version. The code prevents both, under the project lock.
CREATE FUNCTION check_head_moves_by_one() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.head_version NOT IN (OLD.head_version, OLD.head_version + 1) THEN
    RAISE EXCEPTION 'the newest version of a project only goes up by one' USING CONSTRAINT = 'head_moves_by_one';
  END IF;
  IF (NEW.workspace_id, NEW.id, NEW.created_at) IS DISTINCT FROM (OLD.workspace_id, OLD.id, OLD.created_at) THEN
    RAISE EXCEPTION 'only the name, newest version and update time of a project change' USING CONSTRAINT = 'project_keeps_its_origin';
  END IF;
  RETURN NEW;
END
$$;
CREATE TRIGGER head_moves_by_one BEFORE UPDATE ON projects FOR EACH ROW EXECUTE FUNCTION check_head_moves_by_one();

-- The code inserts a version before it moves head_version; version 1 comes with its new project.
CREATE FUNCTION check_version_is_next() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  head integer := (SELECT head_version FROM projects WHERE workspace_id = NEW.workspace_id AND id = NEW.project_id);
BEGIN
  IF NEW.number <> head + 1 AND NOT (NEW.number = 1 AND head = 1) THEN
    RAISE EXCEPTION 'version % does not follow version %', NEW.number, head USING CONSTRAINT = 'version_is_next';
  END IF;
  RETURN NEW;
END
$$;
CREATE TRIGGER version_is_next BEFORE INSERT ON project_versions FOR EACH ROW EXECUTE FUNCTION check_version_is_next();
