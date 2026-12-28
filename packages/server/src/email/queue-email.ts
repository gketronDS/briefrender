// For the parts of Briefrender that have something to tell a person. They write the mail into the
// table `emails` together with their own change; send-emails.ts sends it afterwards.
import type { Database, SqlRunner } from '../db/database.ts';
import type { EmailContent } from './email-types.ts';

const DAYS_TO_KEEP = 30;
const LONGEST_ADDRESS = 254;
// One plain address: no name, no list, nothing that could end the line. Whether it exists only a
// mail can tell.
const ADDRESS = /^[^\s@,;:<>()[\]\\"\p{Cc}]+@[^\s@,;:<>()[\]\\"\p{Cc}]+\.[^\s@,;:<>()[\]\\"\p{Cc}]+$/u;

export interface EmailRequest {
  // A new uuid, made before the transaction: `work` of Database.write may run twice.
  id: string;
  workspaceId: string;
  to: string;
  content: EmailContent;
  // What the mail is about, such as 'video-ready:<job id>'. The same thing is told once; it is
  // remembered for 30 days after the mail was sent.
  dedupeKey: string;
  // For a mail that is of no use later, such as an invitation that runs out.
  uselessAfter?: Date;
}

export async function queueEmail(sql: SqlRunner, request: EmailRequest): Promise<'queued' | 'already_queued' | 'invalid_address'> {
  const { id, workspaceId, to, content, dedupeKey, uselessAfter } = request;
  if (to.length > LONGEST_ADDRESS || !ADDRESS.test(to)) {
    return 'invalid_address';
  }
  const added = await sql.query(
    `INSERT INTO emails (id, workspace_id, kind, dedupe_key, to_address, subject, text_body, html_body, state, next_attempt_at, useless_after, created_at)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, 'queued', clock_timestamp(), $9, clock_timestamp())
     ON CONFLICT ON CONSTRAINT emails_told_once DO NOTHING RETURNING id`,
    [id, workspaceId, content.kind, dedupeKey, to, content.subject, content.text, content.html, uselessAfter ?? null],
  );
  return added.length === 1 ? 'queued' : 'already_queued';
}

// For an invitation that is withdrawn. False when there is no such mail, or it is out already. A
// mail that is being sent at this moment may still arrive.
export async function cancelEmail(sql: SqlRunner, workspaceId: string, dedupeKey: string): Promise<boolean> {
  const cancelled = await sql.query(
    `UPDATE emails SET state = 'cancelled', subject = NULL, text_body = NULL, html_body = NULL, settled_at = clock_timestamp()
     WHERE workspace_id = $1 AND dedupe_key = $2 AND state = 'queued' RETURNING id`,
    [workspaceId, dedupeKey],
  );
  return cancelled.length === 1;
}

export interface EmailStatus {
  // 'sent' only says that the mail service took it; `delivery` says what became of it, once known.
  state: 'queued' | 'sent' | 'refused' | 'blocked' | 'gave_up' | 'cancelled';
  delivery: 'delayed' | 'delivered' | 'failed' | 'bounced' | 'complained' | null;
}

export async function readEmailStatus(sql: SqlRunner, workspaceId: string, dedupeKey: string): Promise<EmailStatus | null> {
  const [email] = await sql.query<EmailStatus>('SELECT state, delivery FROM emails WHERE workspace_id = $1 AND dedupe_key = $2', [workspaceId, dedupeKey]);
  return email ?? null;
}

// For erasing a person. Reports in webhook_receipts still name the address until 30 days after they
// were handled.
export async function forgetEmailsTo(sql: SqlRunner, address: string): Promise<void> {
  await sql.query(
    `UPDATE emails SET to_address = NULL, subject = NULL, text_body = NULL, html_body = NULL,
       state = CASE state WHEN 'queued' THEN 'cancelled' ELSE state END, settled_at = coalesce(settled_at, clock_timestamp())
     WHERE lower(to_address) = lower($1)`,
    [address],
  );
  await sql.query('DELETE FROM blocked_addresses WHERE address = lower($1)', [address]);
}

export async function forgetOldEmails(database: Database): Promise<void> {
  await database.write(async (sql) => {
    await sql.query("DELETE FROM emails WHERE settled_at < clock_timestamp() - $1 * interval '1 day'", [DAYS_TO_KEEP]);
    // An address that may be written to again needs no row, once no older news can come any more.
    await sql.query("DELETE FROM blocked_addresses WHERE NOT is_blocked AND changed_at < clock_timestamp() - $1 * interval '1 day'", [DAYS_TO_KEEP]);
  });
}
