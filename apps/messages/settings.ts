// The settings of the messages program. docs/email-and-webhooks.md explains each one.
import { join } from 'node:path';
import { verifyStandardWebhook } from '../../packages/server/src/webhooks/standard-webhook.ts';
import type { WebhookEnvironment } from '../../packages/server/src/webhooks/webhook-types.ts';

export type EmailSettings =
  // Mails become files, and nothing leaves this computer.
  | { kind: 'folder'; folder: string }
  | { kind: 'resend'; apiKey: string };

export interface MessagesSettings {
  databaseUrl: string;
  email: EmailSettings;
  from: string;
  // None: reports from Resend are not received.
  resendWebhookSecrets: string[];
  environment: WebhookEnvironment;
  host: string;
  port: number;
}

const DEFAULT_PORT = 4190;
const STAND_IN_FROM = 'Briefrender <briefrender@example.com>';
// 'name@example.com' or 'Name <name@example.com>'. A name with a comma must stand in quotes, or it
// would be read as two addresses.
const ADDRESS = '[^\\s<>@,;:"]+@[^\\s<>@,;:"]+\\.[^\\s<>@,;:"]+';
const FROM = new RegExp(`^(?:(?:"[^"\\r\\n]+" ?|[^<>@,;:"\\r\\n]+)<${ADDRESS}>|${ADDRESS})$`);

// Lists everything that is wrong at once. A problem names the setting and never repeats its value,
// because some of them are secret.
export function readSettings(env: Record<string, string | undefined>, homeFolder: string): { settings: MessagesSettings } | { problems: string[] } {
  const read = (name: string): string => env[name]?.trim() ?? '';
  const problems: string[] = [];

  const databaseUrl = read('BRIEFRENDER_DATABASE_URL');
  if (!/^postgres(ql)?:\/\//.test(databaseUrl)) {
    problems.push('BRIEFRENDER_DATABASE_URL must be the address of your PostgreSQL database and start with postgresql://. See docs/saved-projects.md.');
  }

  const choice = read('BRIEFRENDER_EMAIL') || 'folder';
  const apiKey = read('RESEND_API_KEY');
  const from = read('BRIEFRENDER_EMAIL_FROM') || (choice === 'resend' ? '' : STAND_IN_FROM);
  if (choice !== 'folder' && choice !== 'resend') {
    problems.push('BRIEFRENDER_EMAIL must be "folder" (mails become files) or "resend" (real mails).');
  }
  if (choice === 'resend' && apiKey === '') {
    problems.push('RESEND_API_KEY is not set, and real mails need it.');
  }
  if (!FROM.test(from)) {
    problems.push('BRIEFRENDER_EMAIL_FROM must be who the mails are from, such as: Briefrender <hello@example.com>');
  }

  const resendWebhookSecrets = read('RESEND_WEBHOOK_SECRET').split(/\s+/).filter((secret) => secret !== '');
  if (resendWebhookSecrets.length > 0 && !areUsable(resendWebhookSecrets)) {
    problems.push('RESEND_WEBHOOK_SECRET must be the signing secret that Resend shows for the webhook. It starts with whsec_.');
  }

  const environment = read('BRIEFRENDER_ENVIRONMENT') || 'test';
  if (environment !== 'test' && environment !== 'live') {
    problems.push('BRIEFRENDER_ENVIRONMENT must be "test" or "live".');
  }
  const port = Number(read('BRIEFRENDER_MESSAGES_PORT') || DEFAULT_PORT);
  if (!Number.isInteger(port) || port < 0 || port > 65_535) {
    problems.push('BRIEFRENDER_MESSAGES_PORT must be a number from 0 to 65535.');
  }

  if (problems.length > 0) {
    return { problems };
  }
  const folder = read('BRIEFRENDER_EMAIL_FOLDER') || join(homeFolder, 'briefrender-emails');
  return {
    settings: {
      databaseUrl,
      email: choice === 'resend' ? { kind: 'resend', apiKey } : { kind: 'folder', folder },
      from,
      resendWebhookSecrets,
      environment: environment as WebhookEnvironment,
      host: read('BRIEFRENDER_MESSAGES_HOST') || '127.0.0.1',
      port,
    },
  };
}

function areUsable(secrets: string[]): boolean {
  try {
    verifyStandardWebhook(secrets);
    return true;
  } catch {
    return false;
  }
}
