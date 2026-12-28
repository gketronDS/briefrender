// Sends mail through Resend (https://resend.com/docs/api-reference/emails/send-email).
import type { EmailSender, OutgoingEmail, SendResult } from './email-types.ts';

const RESEND_URL = 'https://api.resend.com';
const ANSWER_LIMIT_MS = 20_000;
// Resend repeats this tag in every report about the mail, so a report finds its mail also when the
// answer to our request was lost and we never learned Resend's own id for it.
export const EMAIL_ID_TAG = 'briefrender_email';

export interface ResendOptions {
  apiKey: string;
  // Tests use a server on this computer.
  baseUrl?: string;
}

export function resendSender({ apiKey, baseUrl = RESEND_URL }: ResendOptions): EmailSender {
  return {
    send: async (mail, signal) => {
      let response: Response;
      let answer: unknown;
      try {
        response = await fetch(`${baseUrl}/emails`, {
          method: 'POST',
          headers: {
            authorization: `Bearer ${apiKey}`,
            'content-type': 'application/json',
            'user-agent': 'briefrender',
            // For 24 hours Resend sends only one mail for the same key.
            'idempotency-key': mail.id,
          },
          body: JSON.stringify(requestFor(mail)),
          redirect: 'manual',
          signal: AbortSignal.any([signal, AbortSignal.timeout(ANSWER_LIMIT_MS)]),
        });
        answer = await readJson(response);
      } catch {
        // Perhaps the mail was taken all the same. The key makes it safe to ask again.
        return { kind: 'try_again', reason: 'Resend did not answer', mayBeTaken: true, afterMs: null };
      }
      return readAnswer(response, answer);
    },
  };
}

function requestFor(mail: OutgoingEmail) {
  return {
    from: mail.from,
    to: [mail.to],
    subject: mail.subject,
    text: mail.text,
    html: mail.html,
    tags: [{ name: EMAIL_ID_TAG, value: mail.id }],
  };
}

// Null when the answer is not JSON. Losing the connection halfway is an error, as before it.
async function readJson(response: Response): Promise<unknown> {
  const text = await response.text();
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

function readAnswer(response: Response, answer: unknown): SendResult {
  const { status } = response;
  const id = textIn(answer, 'id');
  if (response.ok && id !== '') {
    return { kind: 'accepted', providerMessageId: id };
  }
  // Only the short name of the error. Its message can repeat the address.
  const name = textIn(answer, 'name');
  const reason = `Resend answered ${status}${/^[a-z_]{1,60}$/.test(name) ? ` ${name}` : ''}`;
  const isOurSettings = name === 'invalid_from_address' || saysWrongKey(textIn(answer, 'message'));
  if (willNeverBeTaken(status, name) && !isOurSettings) {
    return { kind: 'refused', reason };
  }
  const saidNo = isOurSettings || [401, 403, 429].includes(status);
  return { kind: 'try_again', reason, mayBeTaken: !saidNo, afterMs: readRetryAfter(response) };
}

// Everything else can change without a change to the mail: Resend is busy or down (429, 5xx), or the
// key or the sending domain is not set up yet (401, 403) and somebody is about to put it right.
function willNeverBeTaken(status: number, name: string): boolean {
  return status === 400 || status === 422 || name === 'invalid_idempotent_request';
}

// Resend's list of errors has a wrong key under 400 as well as under 401.
function saysWrongKey(message: string): boolean {
  return /api key/i.test(message);
}

function readRetryAfter(response: Response): number | null {
  const seconds = response.headers.get('retry-after') ?? '';
  return /^\d{1,6}$/.test(seconds) ? Number(seconds) * 1000 : null;
}

function textIn(answer: unknown, field: string): string {
  const value = typeof answer === 'object' && answer !== null ? (answer as Record<string, unknown>)[field] : undefined;
  return typeof value === 'string' ? value : '';
}
