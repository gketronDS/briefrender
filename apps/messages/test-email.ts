// Queues one harmless mail, to try the whole way from the table to a mailbox.
import { randomUUID } from 'node:crypto';
import type { Database } from '../../packages/server/src/db/database.ts';
import { videoReadyEmail } from '../../packages/server/src/email/messages.ts';
import { queueEmail } from '../../packages/server/src/email/queue-email.ts';
import { LOCAL_PRINCIPAL } from '../../packages/server/src/ports.ts';

// Null when `to` is not an address.
export async function queueTestEmail(database: Database, to: string): Promise<{ emailId: string; dedupeKey: string } | null> {
  const emailId = randomUUID();
  const dedupeKey = `test:${emailId}`;
  const content = videoReadyEmail({ projectName: 'Test mail', link: 'https://example.com/' });
  const queued = await database.write((sql) => queueEmail(sql, { id: emailId, workspaceId: LOCAL_PRINCIPAL.workspaceId, to, content, dedupeKey }));
  return queued === 'queued' ? { emailId, dedupeKey } : null;
}
