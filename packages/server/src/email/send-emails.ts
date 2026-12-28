// Sends the queued mails, one at a time. Any number of programs may do this at once.
//
// No program can send a mail and note in one step that it did. When the answer is lost, the same
// mail is sent again under the same id, and the mail service delivers it once. Resend remembers an
// id for 24 hours, so 23 hours after an attempt that may have worked a mail is given up: not arriving
// is better than arriving twice. While Resend clearly says no (a wrong key, too many mails), that
// time does not run, and a mail waits up to a week for somebody to put it right.
import type { Database, SqlRunner } from '../db/database.ts';
import type { EmailSender, OutgoingEmail, SendResult } from './email-types.ts';

const SECOND = 1_000;
const MINUTE = 60 * SECOND;
const HOUR = 60 * MINUTE;
// How long to wait after each failed attempt; the last one is used again and again.
const WAITS_MS = [10 * SECOND, MINUTE, 5 * MINUTE, 15 * MINUTE, 30 * MINUTE, HOUR, 2 * HOUR];
const LONGEST_WAIT_MS = 2 * HOUR;
const HOURS_TO_REPEAT = 23;
const DAYS_OF_USE = 7;
const LEASE_MS = MINUTE;
// The sender is told to stop well before another program may take the mail.
const SEND_LIMIT_MS = 45 * SECOND;

export interface SendEmailsOptions {
  database: Database;
  sender: EmailSender;
  // Who the mails are from, such as 'Briefrender <hello@example.com>'.
  from: string;
  // Aborted to shut the program down.
  stop: AbortSignal;
  log(line: string): void;
}

interface ClaimedEmail extends OutgoingEmail {
  attempt: number;
  // No attempt before this one may have worked.
  isFirst: boolean;
  problem: string | null;
  // Why it must not be sent, if there is a reason.
  ending: 'blocked' | 'gave_up' | 'cancelled' | null;
}

// Gives false when there was nothing to do.
export async function sendNextEmail(options: SendEmailsOptions): Promise<boolean> {
  const { database, log } = options;
  const email = await database.write((sql) => claimEmail(sql, options.from));
  if (email === null) {
    return false;
  }
  if (email.ending !== null) {
    await settle(database, email, { state: email.ending, problem: email.problem, providerMessageId: null });
    log(`Mail ${email.id} (${email.kind}): ${email.ending}.`);
    return true;
  }
  const result = await send(options, email);
  await noteResult(database, email, result);
  const reason = 'reason' in result ? `: ${result.reason}` : '';
  log(`Mail ${email.id} (${email.kind}), attempt ${email.attempt}: ${result.kind}${reason}.`);
  return true;
}

// Takes the mail that waits longest, and keeps others from it for a while. The sender's address is
// fixed from the first attempt that may have worked, because a repeat has to be the same mail in
// every letter.
async function claimEmail(sql: SqlRunner, from: string): Promise<ClaimedEmail | null> {
  const [email] = await sql.query<ClaimedEmail>(
    `WITH next AS (
       SELECT id, first_attempt_at IS NULL AS is_first FROM emails WHERE state = 'queued' AND next_attempt_at <= clock_timestamp()
       ORDER BY next_attempt_at LIMIT 1 FOR UPDATE SKIP LOCKED)
     UPDATE emails
     SET attempt = attempt + 1, next_attempt_at = clock_timestamp() + $2 * interval '1 millisecond',
       from_address = coalesce(from_address, $1), first_attempt_at = coalesce(first_attempt_at, clock_timestamp())
     FROM next WHERE emails.id = next.id
     RETURNING emails.id, kind, from_address AS "from", to_address AS "to", subject, text_body AS "text", html_body AS "html", attempt, problem, is_first AS "isFirst",
       CASE
         WHEN first_attempt_at < clock_timestamp() - $3 * interval '1 hour' THEN 'gave_up'
         WHEN created_at < clock_timestamp() - $4 * interval '1 day' THEN 'gave_up'
         WHEN useless_after < clock_timestamp() THEN 'cancelled'
         WHEN EXISTS (SELECT 1 FROM blocked_addresses WHERE address = lower(to_address) AND is_blocked) THEN 'blocked'
       END AS "ending"`,
    [from, LEASE_MS, HOURS_TO_REPEAT, DAYS_OF_USE],
  );
  return email ?? null;
}

async function send({ sender, stop }: SendEmailsOptions, email: ClaimedEmail): Promise<SendResult> {
  const { id, kind, from, to, subject, text, html } = email;
  try {
    return await sender.send({ id, kind, from, to, subject, text, html }, AbortSignal.any([stop, AbortSignal.timeout(SEND_LIMIT_MS)]));
  } catch (error) {
    // Only the kind of error: its message may repeat the address.
    return { kind: 'try_again', reason: `unexpected ${error instanceof Error ? error.name : typeof error}`, mayBeTaken: true, afterMs: null };
  }
}

async function noteResult(database: Database, email: ClaimedEmail, result: SendResult): Promise<void> {
  if (result.kind === 'accepted') {
    return settle(database, email, { state: 'sent', problem: null, providerMessageId: result.providerMessageId });
  }
  if (result.kind === 'refused') {
    return settle(database, email, { state: 'refused', problem: result.reason, providerMessageId: null });
  }
  const usualWaitMs = WAITS_MS[Math.min(email.attempt, WAITS_MS.length) - 1];
  const waitMs = Math.min(Math.max(usualWaitMs, result.afterMs ?? 0), LONGEST_WAIT_MS);
  // Then the next attempt may differ from this one, and its time begins anew.
  const isUntouched = email.isFirst && !result.mayBeTaken;
  await database.write((sql) => sql.query(
    `UPDATE emails SET problem = $3, next_attempt_at = clock_timestamp() + $4 * interval '1 millisecond',
       first_attempt_at = CASE WHEN $5 THEN NULL ELSE first_attempt_at END, from_address = CASE WHEN $5 THEN NULL ELSE from_address END
     WHERE id = $1 AND attempt = $2 AND state = 'queued'`,
    [email.id, email.attempt, result.reason, waitMs, isUntouched],
  ));
}

// Changes nothing when the mail was settled in the meantime, or another program has taken it.
async function settle(database: Database, email: ClaimedEmail, end: { state: string; problem: string | null; providerMessageId: string | null }): Promise<void> {
  await database.write((sql) => sql.query(
    `UPDATE emails SET state = $3, problem = $4, provider_message_id = $5, subject = NULL, text_body = NULL, html_body = NULL, settled_at = clock_timestamp()
     WHERE id = $1 AND attempt = $2 AND state = 'queued'`,
    [email.id, email.attempt, end.state, end.problem, end.providerMessageId],
  ));
}
