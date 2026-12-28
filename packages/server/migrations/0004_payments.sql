-- What a workspace pays for, and which video was made on what. No name, email or card is in here:
-- those are Stripe's to keep. docs/payments.md explains how the tables are used.

-- One row per workspace. Whoever counts videos or changes the plan locks it first, so that two
-- requests that arrive together are counted one after the other.
CREATE TABLE billing_accounts (
  workspace_id uuid PRIMARY KEY REFERENCES workspaces (id),
  -- Null until somebody sets out to pay.
  stripe_customer_id text UNIQUE,
  -- A test customer means nothing to Stripe's live side, and the other way round.
  stripe_mode text CHECK (stripe_mode IN ('test', 'live')),
  -- Each time somebody begins to ask Stripe, the question gets the next number. An answer is kept
  -- only when no later question was answered before it, so a slow old one cannot undo a newer one.
  last_question integer NOT NULL DEFAULT 0,
  last_answer integer NOT NULL DEFAULT 0,
  -- When that began. Null as long as Stripe was never asked.
  asked_at timestamptz,
  -- When an answer was last kept.
  answered_at timestamptz,
  created_at timestamptz NOT NULL,
  CHECK ((stripe_customer_id IS NULL) = (stripe_mode IS NULL)),
  CHECK (last_answer <= last_question)
);
CREATE INDEX billing_accounts_to_ask_again ON billing_accounts (asked_at) WHERE stripe_customer_id IS NOT NULL;

-- What Stripe last said about the subscriptions of a workspace. A copy: Stripe decides.
CREATE TABLE subscriptions (
  workspace_id uuid NOT NULL REFERENCES billing_accounts (workspace_id),
  stripe_subscription_id text PRIMARY KEY,
  status text NOT NULL CHECK (status <> ''),
  -- Null when its price belongs to none of our plans. It then allows nothing.
  plan_key text,
  period_start timestamptz NOT NULL,
  period_end timestamptz NOT NULL,
  -- Set when it will not be renewed.
  ends_at timestamptz,
  -- When we first heard that a payment is late. The days of grace count from here.
  past_due_since timestamptz,
  CHECK ((status = 'past_due') = (past_due_since IS NOT NULL)),
  CHECK (period_start <= period_end)
);
CREATE INDEX subscriptions_of_workspace ON subscriptions (workspace_id);

-- Each time somebody sets out to pay. The row is written before Stripe is asked, and its id goes
-- along as the key of the request. So asking again after a lost answer finds the same payment page.
CREATE TABLE checkouts (
  workspace_id uuid NOT NULL REFERENCES billing_accounts (workspace_id),
  id uuid PRIMARY KEY,
  plan_key text NOT NULL,
  stripe_price_id text NOT NULL,
  -- Null until Stripe has answered.
  stripe_session_id text UNIQUE,
  -- 'open' until it is known that nobody can pay on it any more.
  state text NOT NULL CHECK (state IN ('open', 'closed')),
  -- The account of whoever pressed the button. No foreign key yet, as below.
  started_by uuid NOT NULL,
  created_at timestamptz NOT NULL
);
-- Two open payment pages could both be paid.
CREATE UNIQUE INDEX checkouts_one_open ON checkouts (workspace_id) WHERE state = 'open';

-- On what a video is made: somebody's one free video, or the plan of the workspace. A video is a
-- project with all its corrections and formats, so it is counted once.
CREATE TABLE video_funding (
  workspace_id uuid NOT NULL REFERENCES billing_accounts (workspace_id),
  -- No foreign key: a free video stays used after its project is erased.
  project_id uuid NOT NULL,
  -- Goes up when a video was given up and is begun again. Work that still carries the old number
  -- can no longer finish the video.
  generation integer NOT NULL CHECK (generation >= 1),
  source text NOT NULL CHECK (source IN ('free', 'plan')),
  -- Whose free video it is. It becomes a foreign key once sign-in has brought its table.
  account_id uuid,
  plan_key text,
  -- Which edition of the commercial rules allowed it.
  policy_version text NOT NULL,
  state text NOT NULL CHECK (state IN ('reserved', 'completed', 'released')),
  -- What finished it first.
  completed_by text CHECK (completed_by IN ('download', 'share')),
  created_at timestamptz NOT NULL,
  ended_at timestamptz,
  PRIMARY KEY (workspace_id, project_id, generation),
  CHECK ((source = 'free') = (account_id IS NOT NULL)),
  CHECK ((source = 'plan') = (plan_key IS NOT NULL)),
  CHECK ((state = 'completed') = (completed_by IS NOT NULL)),
  CHECK ((state = 'reserved') = (ended_at IS NULL))
);
CREATE UNIQUE INDEX video_funding_one_per_video ON video_funding (workspace_id, project_id) WHERE state <> 'released';
-- The rule itself: one free video per person, in whatever workspace.
CREATE UNIQUE INDEX video_funding_one_free_video ON video_funding (account_id) WHERE source = 'free' AND state <> 'released';
CREATE INDEX video_funding_of_plan ON video_funding (workspace_id, created_at) WHERE source = 'plan' AND state <> 'released';

-- A reservation ends once. After that its row never changes, and who paid for it never does.
CREATE FUNCTION check_funding_ends_once() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.state <> 'reserved' THEN
    RAISE EXCEPTION 'this video was already finished or given up' USING CONSTRAINT = 'funding_ends_once';
  END IF;
  IF (NEW.workspace_id, NEW.project_id, NEW.generation, NEW.source, NEW.account_id, NEW.plan_key, NEW.policy_version, NEW.created_at)
     IS DISTINCT FROM (OLD.workspace_id, OLD.project_id, OLD.generation, OLD.source, OLD.account_id, OLD.plan_key, OLD.policy_version, OLD.created_at) THEN
    RAISE EXCEPTION 'on what a video was made does not change' USING CONSTRAINT = 'funding_keeps_its_origin';
  END IF;
  RETURN NEW;
END
$$;
CREATE TRIGGER funding_ends_once BEFORE UPDATE ON video_funding FOR EACH ROW EXECUTE FUNCTION check_funding_ends_once();
