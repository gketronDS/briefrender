-- One saved voice.json and the files it names. A track belongs to the project and not to one
-- version: after an edit of one scene, the recordings of the others are still good.
CREATE TABLE voice_tracks (
  workspace_id uuid NOT NULL,
  project_id uuid NOT NULL,
  number integer NOT NULL CHECK (number >= 1),             -- 1, 2, 3 ... given out under the project lock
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
  -- A recording may lie anywhere in the job folder, because voice.json may name it there. It must
  -- end like a sound file, so it is never deck.json, plan.json or voice.json. The file with the
  -- times of the words ends in .json, so it must lie where the voice command writes it. No folder
  -- on the way may hold '.json' in its name: plan.json/a.wav would stand in the way of plan.json.
  -- Limited like the paths of a deck, because it is part of the key.
  path text NOT NULL CHECK (
    char_length(path) <= 500 AND path !~ '^/' AND path !~ '(^|[/\\])[.][.]([/\\]|$)' AND path !~* '[.]json[^/]*/'
    AND (path ~* '[.](wav|m4a|mp3|aiff)$' OR path ~ '^(voice/.+|paid-voice-[^/]+)[.]json$')
  ),
  object_sha256 text NOT NULL,
  PRIMARY KEY (workspace_id, project_id, voice_number, path),
  FOREIGN KEY (workspace_id, project_id, voice_number) REFERENCES voice_tracks (workspace_id, project_id, number),
  FOREIGN KEY (workspace_id, object_sha256) REFERENCES objects (workspace_id, sha256)
);

CREATE TRIGGER never_changes BEFORE UPDATE ON voice_tracks FOR EACH ROW EXECUTE FUNCTION refuse_update();
CREATE TRIGGER never_changes BEFORE UPDATE ON voice_files FOR EACH ROW EXECUTE FUNCTION refuse_update();
