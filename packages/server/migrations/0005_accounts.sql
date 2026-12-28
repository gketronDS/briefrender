-- People, the workspaces they belong to, and their sessions. Passwords are not here: a sign-in
-- provider keeps them, and says who signed in.

-- One person. The id never changes, also when the email address or the provider does. A row is never
-- deleted, because what the person used up (such as a free video) must stay known: erasing a person
-- empties email and name instead.
CREATE TABLE accounts (
  id uuid PRIMARY KEY,
  -- The address that the provider confirmed at the last sign-in. Not unique: it does not decide who
  -- someone is. Two providers can each know the same address, and an address can change hands.
  email text CHECK (char_length(email) BETWEEN 3 AND 320),
  name text CHECK (char_length(name) BETWEEN 1 AND 200),
  created_at timestamptz NOT NULL,
  erased_at timestamptz,
  CHECK ((email IS NULL) = (erased_at IS NOT NULL)),
  CHECK (erased_at IS NULL OR name IS NULL)
);
CREATE FUNCTION refuse_delete() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'rows in % are never deleted', TG_TABLE_NAME USING CONSTRAINT = 'never_deleted';
END
$$;
CREATE TRIGGER never_deleted BEFORE DELETE ON accounts FOR EACH ROW EXECUTE FUNCTION refuse_delete();

-- Who the provider says it is. A table of its own, so that a person can move to another provider and
-- stay the same person.
CREATE TABLE account_identities (
  issuer text NOT NULL CHECK (issuer <> ''),
  subject text NOT NULL CHECK (char_length(subject) BETWEEN 1 AND 255),
  account_id uuid NOT NULL REFERENCES accounts (id),
  created_at timestamptz NOT NULL,
  PRIMARY KEY (issuer, subject)
);
CREATE INDEX account_identities_account ON account_identities (account_id);

-- 'local' is the workspace of the app without accounts, on someone's own computer. Every account has
-- one 'personal' workspace. The work in a 'company' workspace belongs to it, not to who made it.
ALTER TABLE workspaces ADD COLUMN kind text NOT NULL DEFAULT 'local' CHECK (kind IN ('local', 'personal', 'company'));
ALTER TABLE workspaces ADD COLUMN personal_account_id uuid UNIQUE REFERENCES accounts (id);
ALTER TABLE workspaces ADD CONSTRAINT workspaces_personal_has_person CHECK ((kind = 'personal') = (personal_account_id IS NOT NULL));

CREATE TABLE memberships (
  workspace_id uuid NOT NULL REFERENCES workspaces (id),
  account_id uuid NOT NULL REFERENCES accounts (id),
  role text NOT NULL CHECK (role IN ('owner', 'admin', 'member')),
  -- An owner always may. This is for someone an owner gave it to.
  manages_billing boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL,
  -- Set when the person left or was removed. The row stays, and coming back empties this again.
  ended_at timestamptz,
  PRIMARY KEY (workspace_id, account_id)
);
CREATE INDEX memberships_account ON memberships (account_id) WHERE ended_at IS NULL;

CREATE TABLE workspace_invitations (
  id uuid PRIMARY KEY,
  workspace_id uuid NOT NULL REFERENCES workspaces (id),
  email text NOT NULL CHECK (char_length(email) BETWEEN 3 AND 320 AND email = lower(email COLLATE "C")),
  -- Nobody is invited as an owner; an owner makes a member one.
  role text NOT NULL CHECK (role IN ('admin', 'member')),
  -- The link holds the secret itself. Who reads this table cannot join with it.
  secret_sha256 text NOT NULL UNIQUE CHECK (secret_sha256 ~ '^[0-9a-f]{64}$'),
  invited_by uuid NOT NULL REFERENCES accounts (id),
  created_at timestamptz NOT NULL,
  expires_at timestamptz NOT NULL,
  accepted_at timestamptz,
  accepted_by uuid REFERENCES accounts (id),
  revoked_at timestamptz,
  CHECK ((accepted_at IS NULL) = (accepted_by IS NULL)),
  CHECK (accepted_at IS NULL OR revoked_at IS NULL)
);
-- At most one open invitation for an address. A new one takes the place of the one before.
CREATE UNIQUE INDEX workspace_invitations_open ON workspace_invitations (workspace_id, email)
  WHERE accepted_at IS NULL AND revoked_at IS NULL;

CREATE TABLE sessions (
  -- The browser holds the secret itself, as for invitations.
  secret_sha256 text PRIMARY KEY CHECK (secret_sha256 ~ '^[0-9a-f]{64}$'),
  account_id uuid NOT NULL REFERENCES accounts (id),
  -- The workspace that this browser is working in.
  workspace_id uuid NOT NULL REFERENCES workspaces (id),
  created_at timestamptz NOT NULL,
  last_used_at timestamptz NOT NULL,
  expires_at timestamptz NOT NULL
);
CREATE INDEX sessions_account ON sessions (account_id);
CREATE INDEX sessions_expiry ON sessions (expires_at);

-- Who was let in, invited, changed or removed, and by whom. Ids only, never an address or a name.
CREATE TABLE access_events (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  workspace_id uuid NOT NULL REFERENCES workspaces (id),
  actor_account_id uuid NOT NULL REFERENCES accounts (id),
  action text NOT NULL CHECK (action <> ''),
  -- The person or invitation it was done to, when there is one.
  target_id uuid,
  detail json,
  created_at timestamptz NOT NULL
);
CREATE INDEX access_events_workspace ON access_events (workspace_id, id);
CREATE TRIGGER never_changes BEFORE UPDATE ON access_events FOR EACH ROW EXECUTE FUNCTION refuse_update();
