-- Long work, such as writing a plan or making a video, that a worker does while nobody waits for
-- it. This table is also the queue: a worker takes the oldest row that is free. What each state
-- means is in docs/background-jobs.md.
CREATE TABLE jobs (
  workspace_id uuid NOT NULL REFERENCES workspaces (id),
  id uuid NOT NULL,
  -- Null for a job that is about no saved project, or not yet. Erasing a project has to delete its jobs.
  project_id uuid,
  kind text NOT NULL CHECK (kind <> ''),
  actor text NOT NULL,
  -- The same request sent twice is one job, as with mutation_receipts.
  request_id text NOT NULL CHECK (char_length(request_id) BETWEEN 1 AND 200),
  request_sha256 text NOT NULL,
  input json NOT NULL,
  -- What a person has approved. 0 is a job that may not pay for anything.
  max_cost_usd numeric NOT NULL CHECK (max_cost_usd >= 0 AND max_cost_usd < 'Infinity'),
  max_requests integer NOT NULL CHECK (max_requests >= 0),

  state text NOT NULL CHECK (state IN ('queued', 'running', 'needs_input', 'succeeded', 'failed', 'cancelled')),
  -- How far the worker is, for the page: { steps: [{ label, state }], detail }.
  progress json,
  -- Goes up each time a worker takes the job. Only the worker with the newest number may change it.
  attempt integer NOT NULL DEFAULT 0 CHECK (attempt >= 0),
  -- When this time passes without a sign of life, another worker may take the job.
  lease_until timestamptz,
  -- How often a worker went silent, since a person last started the job.
  takeovers integer NOT NULL DEFAULT 0,
  cancel_requested_at timestamptz,
  result json,
  problem json,
  created_at timestamptz NOT NULL,
  updated_at timestamptz NOT NULL,
  ended_at timestamptz,

  PRIMARY KEY (workspace_id, id),
  CONSTRAINT jobs_request_is_new UNIQUE (workspace_id, actor, request_id),
  FOREIGN KEY (workspace_id, project_id) REFERENCES projects (workspace_id, id),
  CHECK ((state = 'running') = (lease_until IS NOT NULL)),
  CHECK ((state IN ('succeeded', 'cancelled')) = (ended_at IS NOT NULL)),
  CHECK (problem IS NULL OR state IN ('needs_input', 'failed'))
);
-- Two jobs at once would both start from the same version, and the second could not be saved after
-- it was paid for.
CREATE UNIQUE INDEX jobs_one_per_project ON jobs (workspace_id, project_id) WHERE state IN ('queued', 'running', 'needs_input');
CREATE INDEX jobs_to_do ON jobs (created_at, id) WHERE state IN ('queued', 'running');

-- Every request to an AI service that a job may pay for. The row is written before the request is
-- sent and completed when the answer is there. So after a crash it is known what was answered, and
-- what may have been paid for without an answer.
CREATE TABLE job_model_calls (
  workspace_id uuid NOT NULL,
  job_id uuid NOT NULL,
  id uuid NOT NULL,
  request_sha256 text NOT NULL CHECK (request_sha256 ~ '^[0-9a-f]{64}$'), -- of the exact request
  label text NOT NULL,
  model text NOT NULL,
  -- 'sent': no answer yet. 'unknown': none will come. 'failed': an answer without a usable reply.
  state text NOT NULL CHECK (state IN ('sent', 'unknown', 'answered', 'failed')),
  -- The most this request can cost.
  ceiling_usd numeric NOT NULL CHECK (ceiling_usd >= 0 AND ceiling_usd < 'Infinity'),
  -- What counts against the approval: the ceiling, until the real cost is known.
  charged_usd numeric NOT NULL CHECK (charged_usd >= 0 AND charged_usd < 'Infinity'),
  is_cost_known boolean NOT NULL,
  -- A person has approved sending this request again.
  is_released boolean NOT NULL DEFAULT false,
  -- { value, usage } or { code, message, usage }. Taken away when the job has ended.
  answer json,
  sent_at timestamptz NOT NULL,
  settled_at timestamptz,
  PRIMARY KEY (workspace_id, job_id, id),
  FOREIGN KEY (workspace_id, job_id) REFERENCES jobs (workspace_id, id)
);
-- At most one request of a kind is under way or waits for a person's answer.
CREATE UNIQUE INDEX job_model_calls_sent_once ON job_model_calls (workspace_id, job_id, request_sha256) WHERE NOT is_released;
