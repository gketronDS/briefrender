# Emails and webhooks

Briefrender sends an email when something waits for a person: a video is ready, work needs an answer, or somebody is invited to a workspace. [Resend](https://resend.com) delivers these emails and reports back whether they arrived. Such a report is a webhook: a request that another service sends to us. Other services, such as Stripe for payments, use the same way in.

```
 a part of Briefrender          PostgreSQL              npm run messages            Resend
 ─────────────────────          ──────────              ────────────────            ──────
 its change + queueEmail  ───►  emails: queued   ────►  sendNextEmail       ────►   takes the mail
                                emails: sent     ◄────                      ◄────   its id
                                                                                       │
                                webhook_receipts ◄────  answerWebhook       ◄────   "delivered"
                                      │                 (checks the signature,
                                      │                  stores, answers 200)
                                      └──────────────►  processNextWebhook
                                emails: delivered ◄───  resendEventHandler
```

Nothing in the app queues an email yet. The pages that do come with sign-in and with background jobs.

## Try it for free

You need the database from [Save a project](saved-projects.md). Then, in one terminal:

```sh
npm run cli -- project migrate
npm run messages
```

and in another one:

```sh
npm run messages -- test you@example.com
```

The mail appears as two files in `briefrender-emails` in your home folder. Open the `.html` file to see it as its reader would. Nothing is sent. Ctrl-C ends the program.

## Send real emails

Real mail is a choice of its own. A Resend key alone sends nothing.

| Setting | What it is |
| --- | --- |
| `BRIEFRENDER_EMAIL` | `folder` (as above, also when it is not set) or `resend` for real mail |
| `RESEND_API_KEY` | A key from Resend. Choose "Sending access", which can do nothing but send. |
| `BRIEFRENDER_EMAIL_FROM` | Who the mails are from, such as `Briefrender <hello@example.com>`. Its domain must be verified at Resend. |
| `RESEND_WEBHOOK_SECRET` | The signing secret of the webhook, which starts with `whsec_`. Without it no reports are received. While you replace it, write the old and the new one with a space between. |
| `BRIEFRENDER_EMAIL_FOLDER` | Another folder for the free stand-in |
| `BRIEFRENDER_MESSAGES_HOST`, `BRIEFRENDER_MESSAGES_PORT` | Where webhooks are received; by default `127.0.0.1` and `4190`, which only this computer can reach |
| `BRIEFRENDER_ENVIRONMENT` | `test` (also when it is not set) or `live`. Events of the two are kept apart. |

Type the key and the secret yourself in the terminal, or put them where the server keeps its secrets. Never put them in a chat, a file of this repository or a pull request.

To try real mail without writing to anybody, send to Resend's own test addresses: `delivered@resend.dev`, `bounced@resend.dev` and `complained@resend.dev`.

The webhook at Resend needs a public `https` address that ends in `/webhooks/resend`, so it can be set up once Briefrender runs on a server. Choose these events: `email.sent`, `email.delivered`, `email.delivery_delayed`, `email.failed`, `email.bounced`, `email.complained`, `email.suppressed` and `suppression.removed`.

## What becomes of an email

| State | Meaning |
| --- | --- |
| `queued` | Waits to be sent, or to be tried again. |
| `sent` | Resend took it. That does not mean that it arrived; `delivery` says that later. |
| `refused` | Resend will never take this mail. |
| `blocked` | The address does not exist, or its owner called an earlier mail spam. Nothing was sent. |
| `gave_up` | An answer was missing and 23 hours have passed, so it may have arrived; or it could not be sent for a week. |
| `cancelled` | It was called off, or it had become useless, such as an invitation that ran out. |

`delivery` is empty until a report comes, and then `delayed`, `delivered`, `failed`, `bounced` or `complained`. Reports come in any order. The one that stands further to the right in that list wins.

## When something breaks

| What happens | What Briefrender does |
| --- | --- |
| The change that a mail is about is not saved | There is no mail either: both are written in one transaction. |
| The same thing is told twice | One mail: `dedupeKey` says what it is about. It is remembered for 30 days after the mail was sent. |
| Resend's answer is lost, or the program dies while it sends | The same mail is sent again under the same id, and Resend delivers it once. Resend remembers an id for 24 hours, so 23 hours after the first attempt that may have worked the mail is given up. |
| Resend is down | It is tried again after 10 seconds, then less and less often, up to every 2 hours. |
| The key or the sender's address is wrong, or the day's limit is used up | The same. Resend clearly did not take the mail, so it waits up to a week and then goes out with the corrected settings. |
| The database is away when a webhook comes | The answer is 503, and the service sends it again later. |
| A webhook comes twice | One row in `webhook_receipts`, handled once. |
| Somebody else sends a webhook | The signature is wrong. The answer is 400 and nothing is stored. |
| An old webhook is caught and sent again | The signature holds for five minutes, and its id is known. |
| A webhook cannot be handled | Ten tries over about sixteen hours. Then it waits for a person: `npm run messages -- open` lists it, and `npm run messages -- retry <id>` handles it again. |

## Send an email from another part of Briefrender

Write the words in `packages/server/src/email/messages.ts`. Queue the mail inside the transaction that makes the change:

```ts
const emailId = ids.newId();
await database.write(async (sql) => {
  // ... your own change ...
  await queueEmail(sql, {
    id: emailId,
    workspaceId,
    to: address,
    content: videoReadyEmail({ projectName, link }),
    dedupeKey: `video-ready:${jobId}`,
  });
});
```

Only write to an address that its owner has confirmed. `readEmailStatus` tells what became of the mail and `cancelEmail` calls it off. When a person is erased, call `forgetEmailsTo` in the same transaction.

These mails are about something the person has going on. Advertising needs consent and a way to unsubscribe, and does not belong here.

## Receive webhooks from another service

Write a `WebhookSource` (`packages/server/src/webhooks/webhook-types.ts`) and add it to `sourcesFor` in `apps/messages/main.ts`. It is then heard at `/webhooks/<provider>`. `apps/messages/resend-source.ts` is the example.

- `verify` checks the signature on the bytes as they came. `verifyStandardWebhook` fits every service that follows [Standard Webhooks](https://www.standardwebhooks.com).
- `handle` runs after the service has its answer. It may run more than once for one event, and two may run at the same moment. To make a change exactly once, call `markProcessed` in the transaction that makes it, and undo the change when that gives `false`.
- Events come in any order. Where it matters, ask the service how things are now.
- It has 45 seconds for a try; then its signal is aborted and the next event is handled. No transaction is open around it, so it may ask other services.

## Use another service than Resend

What is Resend's own is in `resend-sender.ts`, `resend-events.ts` and `resend-source.ts`. Another service needs its own version of these. It must accept an id that makes a repeat harmless, or a lost answer can mean two mails.

## What is kept

- The words of a mail are deleted as soon as it is sent or given up, because an invitation holds a secret link. In the free stand-in they stay in the folder until you delete them.
- The rest of a mail's row, with the address, is deleted after 30 days.
- The content of a webhook, which can hold an address, is deleted 30 days after it was handled. Its id stays, so that a late repeat is known. One that waits for a person is kept until somebody has dealt with it.
- A blocked address stays until 30 days after it is removed from the list at Resend, or until the person is erased.
- The log names mails by their id, never by address or content.

## Not built yet

- Pages and jobs that queue these mails, and a list of notifications inside the app.
- Settings with which a person chooses what they are told.
- Marketing email.
- Reading mail that people send us.
- Starting this program with `npm run on`, or on AWS.

## Never tried

Resend itself. The tests use a small stand-in server on your own computer. Its answers and reports follow [Resend's documentation](https://resend.com/docs/webhooks/event-types).
