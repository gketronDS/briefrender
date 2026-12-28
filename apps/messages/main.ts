// npm run messages                      receive webhooks and send the queued mails, until Ctrl-C
// npm run messages -- test <address>    queue one test mail
// npm run messages -- open              list the webhooks that are not settled
// npm run messages -- retry <id>        handle one of them again
import { homedir } from 'node:os';
import { fileURLToPath } from 'node:url';
import type { Database } from '../../packages/server/src/db/database.ts';
import { readMigrations, schemaState } from '../../packages/server/src/db/migrate.ts';
import { openPgDatabase } from '../../packages/server/src/db/pg-database.ts';
import { folderSender } from '../../packages/server/src/email/folder-sender.ts';
import { resendSender } from '../../packages/server/src/email/resend-sender.ts';
import { listOpenReceipts, retryReceipt } from '../../packages/server/src/webhooks/receipts.ts';
import type { WebhookSource } from '../../packages/server/src/webhooks/webhook-types.ts';
import { resendSource } from './resend-source.ts';
import { readSettings } from './settings.ts';
import type { MessagesSettings } from './settings.ts';
import { startMessages } from './start-messages.ts';
import { queueTestEmail } from './test-email.ts';

const MIGRATIONS_FOLDER = fileURLToPath(new URL('../../packages/server/migrations', import.meta.url));
const USAGE = 'Use: npm run messages [-- test <address> | open | retry <id>]';

function whereMailsGo({ email }: MessagesSettings): string {
  return email.kind === 'resend' ? 'Mails are REAL and go out through Resend.' : `Mails become files in ${email.folder}; none leaves this computer.`;
}

function sourcesFor(database: Database, settings: MessagesSettings): WebhookSource[] {
  const { environment, resendWebhookSecrets } = settings;
  return resendWebhookSecrets.length === 0 ? [] : [resendSource(database, environment, resendWebhookSecrets)];
}

async function run(database: Database, settings: MessagesSettings): Promise<number> {
  const { email, from, host, port } = settings;
  const sources = sourcesFor(database, settings);
  const sender = email.kind === 'resend' ? resendSender(email) : folderSender(email.folder);
  const running = await startMessages({ database, sender, from, sources, host, port, log: (line) => console.log(line) });
  console.log(whereMailsGo(settings));
  for (const { provider } of sources) {
    console.log(`Webhooks of ${provider} are received at ${running.address}/webhooks/${provider}`);
  }
  if (sources.length === 0) {
    console.log('No webhooks are received: RESEND_WEBHOOK_SECRET is not set.');
  }
  await new Promise<void>((resolve) => {
    process.once('SIGINT', resolve);
    process.once('SIGTERM', resolve);
  });
  await running.close();
  return 0;
}

async function sendTest(database: Database, settings: MessagesSettings, to: string): Promise<number> {
  if ((await queueTestEmail(database, to)) === null) {
    console.error('That is not an email address. Nothing was queued.');
    return 1;
  }
  console.log(`One test mail is queued. "npm run messages" sends it. With the settings of this terminal: ${whereMailsGo(settings)}`);
  return 0;
}

async function listOpen(database: Database): Promise<number> {
  const receipts = await listOpenReceipts(database);
  for (const { id, provider, eventType, state, problem, receivedAt } of receipts) {
    console.log(`${id}  ${receivedAt.toISOString()}  ${provider} ${eventType}  ${state}${problem === null ? '' : `: ${problem}`}`);
  }
  console.log(`${receipts.length} not settled.`);
  return 0;
}

async function retry(database: Database, receiptId: string): Promise<number> {
  const willRetry = await retryReceipt(database, receiptId);
  console.log(willRetry ? 'It is handled again when "npm run messages" runs.' : 'No webhook with this id waits for a person.');
  return willRetry ? 0 : 1;
}

async function main([command, value, ...more]: string[]): Promise<number> {
  const isKnown = more.length === 0
    && (command === undefined || (command === 'open' && value === undefined) || (['test', 'retry'].includes(command) && value !== undefined));
  if (!isKnown) {
    console.error(USAGE);
    return 2;
  }
  const read = readSettings(process.env, homedir());
  if ('problems' in read) {
    console.error(read.problems.join('\n'));
    return 1;
  }
  const { settings } = read;
  const database = openPgDatabase(settings.databaseUrl);
  try {
    const { status } = await schemaState(database, await readMigrations(MIGRATIONS_FOLDER));
    if (status !== 'current') {
      console.error(status === 'behind' ? 'The database lacks tables. Run: npm run cli -- project migrate' : 'The tables of this database do not fit this version of Briefrender.');
      return 1;
    }
    switch (command) {
      case 'test':
        return await sendTest(database, settings, value);
      case 'open':
        return await listOpen(database);
      case 'retry':
        return await retry(database, value);
      default:
        return await run(database, settings);
    }
  } finally {
    await database.close();
  }
}

try {
  process.exitCode = await main(process.argv.slice(2));
} catch (error) {
  // The messages of the database code never hold its address or anything from a row.
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
}
