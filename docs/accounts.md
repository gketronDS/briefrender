# Accounts, workspaces and signing in

On your own computer the app has no sign-in: whoever sits there is the only person. For customers it is started with accounts. Then everybody signs in first, and sees only the videos of the workspace they are in.

## Try it on your computer

You need the database of [saved projects](saved-projects.md), with its tables made by `npm run cli -- project migrate`. Then:

```sh
npm run cli -- app ~/briefrender-accounts --pretend-sign-in
```

Open the address it prints. A pretend service stands in for the real one. It asks for no password: type any address, and another address is another person. It answers on this computer only, on the port after the app's own. Start the app with the same port each time: with another one everybody is a new person. An address that begins with `unconfirmed` shows what happens to one that nobody confirmed.

The folder gets one subfolder for each workspace. Use a new one, not the folder of your own videos: videos that lie directly in it are not shown.

## With a real sign-in service

```sh
npm run cli -- app <videos folder> --sign-in
```

| Setting | What it is |
| --- | --- |
| `BRIEFRENDER_DATABASE_URL` | The address of the PostgreSQL database |
| `BRIEFRENDER_APP_ADDRESS` | The address people open, such as `https://app.example.com`. Only https, no path |
| `BRIEFRENDER_SIGN_IN_ISSUER` | The address of the sign-in service |
| `BRIEFRENDER_SIGN_IN_CLIENT_ID` | What the service calls this app |
| `BRIEFRENDER_SIGN_IN_CLIENT_SECRET` | The secret the service gave this app. Never in a file of the repository |

When one is missing the app does not start. It never falls back to an app without sign-in.

The program still listens on `127.0.0.1` only. Something in front of it has to take the requests from outside over https and pass them on with the same `Host`. That is not part of this repository yet.

At the service, make an application for OpenID Connect with a client secret, the scopes `openid`, `profile` and `email`, and the one address people return to: `<app address>/sign-in/done`.

**Any service that speaks OpenID Connect should work** (so far only the pretend one was tried): Clerk (as an identity provider), Auth0, Amazon Cognito, Keycloak. Only `sign-in-provider.ts` knows there is one. Changing it means changing three settings, and then giving each account its identity at the new service: a row in `account_identities`. The person, their workspaces and their videos stay the same. An address alone never joins two accounts, because addresses change hands.

## Who may do what

Everyone has a personal workspace that nobody else can enter. For a company, make a workspace on the page "Account" and invite people.

| | Owner | Admin | Member |
| --- | --- | --- | --- |
| Make and change videos | yes | yes | yes |
| Invite and remove members and admins | yes | yes | no |
| Make, change and remove owners | yes | no | no |
| Manage billing | yes | only if an owner says so | only if an owner says so |

- The videos of a company belong to its workspace. When someone leaves, they stay.
- A workspace always has an owner. The last one cannot leave or step down.
- An invitation is a link for one address. It works once, for 7 days, and only for someone who is signed in with that address. A new one for the same address replaces it. When someone leaves, is removed, or may not invite any more, the open invitations they sent end too. One person can send 50 in 24 hours.
- Removing someone counts from their next request on. Work that they had started before goes on to its end.

## Signing out

A session lasts 30 days, or 7 days without a visit. "Sign out" ends it on the server, so a copy of the cookie is worth nothing afterwards. "Sign out on all devices" ends all of them. Neither signs the person out of the sign-in service itself: on a shared computer, sign out there too.

Someone who is locked at the sign-in service cannot sign in again, but a session they already have goes on until it ends. To lock them out at once, also delete their rows in `sessions`.

## What is not there yet

- **Nothing that costs money.** The app with accounts gets no Anthropic and no ElevenLabs key, also when the environment has one. First it has to be settled who may spend whose money.
- **Not safe for strangers' files yet.** Files are still read by the app itself and not in a [container of their own](untrusted-files.md).
- Erasing an account, company sign-on (SSO), and mails with invitations. Until mails are there, the page shows the link once, to send yourself.
- Videos are still folders on the server's disk, and a folder does not note who changed it.

## For maintainers

- `packages/server/src/accounts/` holds the rules, and asks the database again inside the transaction of each change. A role that was read when the request came in is never enough. `membership.ts` says what a role may do.
- A change to a workspace's people locks the workspace first, then the membership, then the rest. Keep that order, and lock with `FOR NO KEY UPDATE`: a plain `FOR UPDATE` also stops whoever only adds a row that names the workspace, and the two can then wait for each other in a circle.
- Sessions and invitations are stored as hashes. Whoever reads the database cannot use one.
- `accounts` rows are never deleted; the table refuses it. Erasing a person empties the address and the name and sets `erased_at`, so that what they used up stays known. `access_events` holds ids only.
- `apps/web/server/accounts/signed-in-app.ts` is the only way in. It answers without a session only what is the same for everyone. An address for another service's messages goes into `publicRoutes`, and has to check by itself who is asking.
- Each workspace has a web app of its own in the server's memory (`workspace-apps.ts`), with its own folder, editors and page secrets. It stays until the server ends.
- Sending invitations: give `startSignedInApp` a `sendInvitation`. It runs in the transaction of the invitation, so it may only write to the database.

`npm run test:database` runs the rules and the whole way through signing in, with the pretend service.
