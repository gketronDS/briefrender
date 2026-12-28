-- What other services tell Briefrender (webhooks), and the emails that Briefrender sends.
-- docs/email-and-webhooks.md describes both.

-- One row for each event that a service sent and that carried a genuine signature. It is written
-- before the service gets its answer, so an event that was accepted cannot be lost.
CREATE TABLE webhook_receipts (
  id uuid PRIMARY KEY,
  provider text NOT NULL CHECK (provider <> ''),
  environment text NOT NULL CHECK (environment IN ('test', 'live')),
  -- Which account at the provider. An event id is only unique inside one.
  instance text NOT NULL CHECK (instance <> ''),
  event_id text NOT NULL CHECK (char_length(event_id) BETWEEN 1 AND 255),
  event_type text NOT NULL,
  -- Exactly as it came. Taken away some time after the event is settled: it names people.
  body text,
  -- 'received': to do. 'needs_attention': a person has to look.
  state text NOT NULL CHECK (state IN ('received', 'processed', 'ignored', 'needs_attention')),
  problem text,
  attempt integer NOT NULL DEFAULT 0 CHECK (attempt >= 0),
  -- When it may be taken. A worker that takes it moves this ahead, so that another takes over if
  -- the first one dies.
  next_attempt_at timestamptz NOT NULL,
  received_at timestamptz NOT NULL,
  settled_at timestamptz,
  CONSTRAINT webhook_receipts_event_is_new UNIQUE (provider, environment, instance, event_id),
  CHECK ((state IN ('processed', 'ignored')) = (settled_at IS NOT NULL)),
  CHECK (body IS NOT NULL OR settled_at IS NOT NULL)
);
CREATE INDEX webhook_receipts_to_do ON webhook_receipts (next_attempt_at) WHERE state = 'received';

-- Emails to one person each. A row is written in the same transaction as the change it tells
-- about, so there is no mail about a change that was not saved, and no change without its mail.
CREATE TABLE emails (
  -- Also what the provider knows a repeat by, so it stays the same for every attempt.
  id uuid PRIMARY KEY,
  workspace_id uuid NOT NULL REFERENCES workspaces (id),
  kind text NOT NULL CHECK (kind <> ''),
  -- What the mail is about, such as 'video-ready:<job id>'. The same thing is told once.
  dedupe_key text NOT NULL CHECK (char_length(dedupe_key) BETWEEN 1 AND 200),
  -- Null once the person was erased.
  to_address text,
  -- Set with first_attempt_at. A repeat must be the same mail in every letter.
  from_address text,
  -- Taken away as soon as nothing is left to send: an invitation holds a secret link.
  subject text,
  text_body text,
  html_body text,
  -- 'sent': the provider took it. 'gave_up': it may or may not have been sent.
  state text NOT NULL CHECK (state IN ('queued', 'sent', 'refused', 'blocked', 'gave_up', 'cancelled')),
  -- What the provider said later about its way to the person.
  delivery text CHECK (delivery IN ('delayed', 'delivered', 'failed', 'bounced', 'complained')),
  problem text,
  provider_message_id text,
  attempt integer NOT NULL DEFAULT 0 CHECK (attempt >= 0),
  -- The first attempt that may have worked. Null while the provider has clearly said no each time.
  first_attempt_at timestamptz,
  next_attempt_at timestamptz NOT NULL,
  -- After this the mail is of no use, such as an invitation that has run out.
  useless_after timestamptz,
  created_at timestamptz NOT NULL,
  settled_at timestamptz,
  CONSTRAINT emails_told_once UNIQUE (workspace_id, dedupe_key),
  CHECK ((state = 'queued') = (settled_at IS NULL)),
  CHECK (state <> 'queued' OR (to_address IS NOT NULL AND subject IS NOT NULL AND text_body IS NOT NULL AND html_body IS NOT NULL)),
  CHECK (state = 'queued' OR (subject IS NULL AND text_body IS NULL AND html_body IS NULL))
);
CREATE INDEX emails_to_do ON emails (next_attempt_at) WHERE state = 'queued';

-- Addresses that do not exist, or whose owner called our mail spam. Writing to them again harms
-- the delivery of everybody's mail.
CREATE TABLE blocked_addresses (
  address text PRIMARY KEY CHECK (address = lower(address)),
  is_blocked boolean NOT NULL,
  reason text NOT NULL CHECK (reason IN ('bounced', 'complained', 'suppressed', 'removed')),
  -- When it happened at the provider. News can arrive in any order, and older news changes nothing.
  changed_at timestamptz NOT NULL
);
