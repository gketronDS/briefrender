# Payments

How a workspace pays for Briefrender, and what decides whether somebody may make a video.

Nothing here has taken money or talked to the real Stripe. The numbers of videos per plan are
placeholders, and there is no page for it yet. See "What is missing" at the end.

```
 Choose a plan ──▶ startCheckout ──▶ Stripe's own payment page
                                             │ pays
                                             ▼
 what may be used ◀── askStripe ◀── a signed message from Stripe
        │              "how are things now?"
        ▼
 reserveVideo ──▶ made on the plan, or on the person's one free video, or refused
```

## The three rules

1. **Only Stripe's answer counts.** Coming back from the payment page proves nothing. A message
   from Stripe is not believed for what it says either, because messages come twice, late and in
   the wrong order. It is only a reason to ask Stripe how things are now.
2. **A workspace can have one payment page open.** Pressing twice or in two tabs leads to the
   same page. Choosing another plan first closes the page before it.
3. **One free video per person.** Another workspace, or deleting the project, gives no second one.
   Correcting a video and making it in other formats are still the same video.

## Who may make a video

`reserveVideo` runs in the same transaction that starts the work, before anything costs money.

| The workspace | What happens |
| --- | --- |
| has a paid plan | the video is made on the plan, until its videos for this period are used |
| has a plan with a failed payment | goes on for the days of grace, then is refused |
| pays for a price that we do not know | is refused, and whoever runs Briefrender is told |
| has no plan | the video is the person's free one, if they still have it |

A failed company payment never uses up somebody's own free video.

A free video is used once it is finished: with the first download or share link (`completeVideo`),
not with a preview. A video that is given up before that (`releaseVideo`) frees its place. Each new
beginning has the next `generation` number, so work left over from an earlier one cannot finish it.

## When things go wrong

- **Stripe's answer gets lost.** The request is sent again with the same key, and Stripe carries it
  out once. If that fails too, the next press begins anew.
- **A slow answer arrives after a newer one.** Questions are numbered, and the older one is dropped.
- **A message never arrives.** `askAgainWhereDue` is made for a schedule and asks again. The
  schedule itself does not exist yet.
- **A renewal is heard of late.** A paid plan goes on for one day longer than its period.
- **A refund or a disputed payment.** The message waits for a person. What it means for the plan
  is not decided.

## Settings

Type them yourself, and never into a chat. Without any of them payments are off.

| Setting | What it is |
| --- | --- |
| `BRIEFRENDER_STRIPE_SECRET_KEY` | the secret key, `sk_test_...`, or a restricted one, `rk_test_...` |
| `BRIEFRENDER_STRIPE_WEBHOOK_SECRETS` | the webhook's signing secret, `whsec_...`; two with a comma while one is replaced |
| `BRIEFRENDER_STRIPE_PRICE_INDIVIDUAL` | the price of that plan, `price_...`; a plan without one is not for sale. When a price changes, put the new one first and keep the earlier ones after a comma, or whoever pays them loses the plan |
| `BRIEFRENDER_STRIPE_PRICE_FREQUENT_CREATOR` | the same |
| `BRIEFRENDER_STRIPE_PRICE_TEAM` | the same |

A live key is refused as long as `commercial-policy.ts` says that its numbers are placeholders.

The live side needs its own database: a workspace that began to pay on the test side cannot buy there.

At Stripe the webhook needs these events: `customer.subscription.*`, `checkout.session.*`,
`invoice.paid`, `invoice.payment_failed`, `invoice.payment_action_required`, `charge.refunded` and
`charge.dispute.created`.

## Where to look

All of it is in `packages/server/src/billing`.

| File | What it does |
| --- | --- |
| `commercial-policy.ts` | the plans and their limits |
| `entitlement.ts` | what a subscription allows at this moment |
| `video-funding.ts` | on what a video is made |
| `checkout.ts` | the payment page and the portal |
| `ask-stripe.ts` | keeps our copy of the subscriptions up to date |
| `stripe-webhook.ts` | checks a message and acts on it |
| `stripe-payments.ts` | the only file that talks to Stripe |
| `billing-view.ts` | what a page can show |

## Tests

`npm run test:pipeline` and `npm run test:database`. They use the real Stripe library against a
pretend Stripe on your computer (`testing/pretend-stripe.ts`) and need no account or key.

## What is missing

- The plans: prices, videos per plan, days of grace, trials, refunds and tax.
- A page to choose a plan, and the join with sign-in and with the program that receives webhooks.
- The jobs that make videos do not call `reserveVideo` yet, so nothing is limited so far.
- A limit on how often one video can be corrected.
- A first try with a real test account of Stripe.
