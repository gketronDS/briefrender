-- First of all, wait for the saves that are under way, and let new ones wait. The keys below lock
-- several tables, one after another. A save that had written to one of them would wait for the next,
-- while this file waited for the first. Every save begins by locking its project, so this one lock
-- keeps them all out. Opening and listing projects goes on.
LOCK TABLE projects IN EXCLUSIVE MODE;

-- One saved voice.json and the files it names. A track belongs to the project and not to one
-- version: after an edit of one scene, the recordings of the others are still good.
CREATE TABLE voice_tracks (
  workspace_id uuid NOT NULL,
  project_id uuid NOT NULL,
  number integer NOT NULL CHECK (number >= 1),             -- 1, 2, 3 ... given out under the project lock
  id uuid NOT NULL UNIQUE,                                 -- what a newer track says it replaces
  version_number integer NOT NULL,                         -- the version it was recorded for
  body json NOT NULL CHECK (json_typeof(body) = 'object'), -- voice.json as it was written
  body_sha256 text NOT NULL CHECK (body_sha256 ~ '^[0-9a-f]{64}$'),
  actor text NOT NULL,
  created_at timestamptz NOT NULL,
  PRIMARY KEY (workspace_id, project_id, number),
  FOREIGN KEY (workspace_id, project_id, version_number) REFERENCES project_versions (workspace_id, project_id, number)
);

CREATE TABLE voice_files (
  workspace_id uuid NOT NULL,
  project_id uuid NOT NULL,
  voice_number integer NOT NULL,
  -- A recording may lie nearly anywhere in the job folder, because voice.json may name it there.
  -- Not in assets/, where it could take the place of a picture of the deck. It must end like a
  -- sound file, so it is never deck.json, plan.json or voice.json. The file with the times of the
  -- words ends in .json, so it must lie where the voice command writes it. No folder on the way
  -- may hold '.json' in its name: plan.json/a.wav would stand in the way of plan.json.
  -- The code checks more: no backslash or colon at all, no empty or '.' part, no name of more than
  -- 255 bytes, and no letters that a Mac takes for those of 'assets' or '.json'.
  path text NOT NULL CHECK (
    char_length(path) <= 500 -- As for the pictures of a deck: the path is part of the key.
    AND path !~ '^/' AND path !~ '(^|[/\\])[.][.]([/\\]|$)' AND path !~* '[.]json[^/]*/' AND path !~* '^assets/'
    AND (path ~* '[.](wav|m4a|mp3|aiff)$' OR path ~ '^(voice/.+|paid-voice-[^/]+)[.]json$')
  ),
  object_sha256 text NOT NULL,
  PRIMARY KEY (workspace_id, project_id, voice_number, path),
  FOREIGN KEY (workspace_id, project_id, voice_number) REFERENCES voice_tracks (workspace_id, project_id, number),
  FOREIGN KEY (workspace_id, object_sha256) REFERENCES objects (workspace_id, sha256)
);

-- The clips that were paid for, and the record that lies beside each. The voice command finds them by
-- name instead of paying again, also those that voice.json no longer names, or never did because a
-- run stopped halfway. So they are kept apart from the tracks. Someone can edit a clip under its own
-- name; then both files are kept, and the one with the highest number is the newest.
CREATE TABLE paid_clips (
  workspace_id uuid NOT NULL,
  project_id uuid NOT NULL,
  path text NOT NULL CHECK (
    char_length(path) <= 500 AND path ~ '^(voice/elevenlabs/|paid-voice-)[^/\\]+$'
    AND (path ~* '[.](wav|m4a|mp3|aiff)$' OR path ~ '[.]json$')
  ),
  -- 1, 2, 3 ... for each time that clips were kept, given out under the project lock. A clock can go
  -- backwards; this cannot. In the key, because a clip can also return to an earlier content.
  number integer NOT NULL CHECK (number >= 1),
  object_sha256 text NOT NULL,
  created_at timestamptz NOT NULL,
  PRIMARY KEY (workspace_id, project_id, path, number),
  FOREIGN KEY (workspace_id, project_id) REFERENCES projects (workspace_id, id),
  FOREIGN KEY (workspace_id, object_sha256) REFERENCES objects (workspace_id, sha256)
);

CREATE TRIGGER never_changes BEFORE UPDATE ON voice_tracks FOR EACH ROW EXECUTE FUNCTION refuse_update();
CREATE TRIGGER never_changes BEFORE UPDATE ON voice_files FOR EACH ROW EXECUTE FUNCTION refuse_update();
CREATE TRIGGER never_changes BEFORE UPDATE ON paid_clips FOR EACH ROW EXECUTE FUNCTION refuse_update();
