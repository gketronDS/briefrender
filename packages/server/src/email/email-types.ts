// What a service that delivers email has to do for us. Everything about Resend is in
// resend-sender.ts and resend-events.ts, so another service means two other files.

export interface EmailContent {
  // Which of our messages it is, such as 'video-ready'.
  kind: string;
  subject: string;
  text: string;
  html: string;
}

export interface OutgoingEmail extends EmailContent {
  // The same for every attempt. The service must deliver mails with the same id only once.
  id: string;
  from: string;
  to: string;
}

// A reason is stored and logged, so it never holds an address or anything from the mail.
export type SendResult =
  | { kind: 'accepted'; providerMessageId: string }
  // Not now, or it is not known whether the mail was taken. `afterMs` is how long the service asked
  // us to wait, if it did.
  | { kind: 'try_again'; reason: string; afterMs: number | null }
  // This mail will never be taken.
  | { kind: 'refused'; reason: string };

export interface EmailSender {
  send(mail: OutgoingEmail, signal: AbortSignal): Promise<SendResult>;
}
