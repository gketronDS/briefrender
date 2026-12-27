# Collecting traces from another machine

Langfuse can run on your laptop while the plan runs happen on a server. The server cannot send its traces to a laptop that is asleep, so it saves them as files in a storage both can reach. A small program on the laptop, the collector, loads the new ones into Langfuse.

```
plan run on the server  →  storage (a folder or a bucket)  →  collector on the laptop  →  Langfuse on the laptop
```

The server never needs the address or the keys of your Langfuse. The laptop is never reached from outside: it does all the asking.

**What has never been tried:** a real bucket at any provider, and a real Langfuse server. The tests use plain folders, a small stand-in for S3 storage and a stand-in for Langfuse, all on one machine. Addresses with the bucket's name in front of the host name (everything but path style), and sign-in by single sign-on, have not been tried either.

## Load what is there

Set the same three `LANGFUSE_…` variables as for a run (see [tracing-with-langfuse.md](tracing-with-langfuse.md)), or read them from the file that the Langfuse setup made:

```
node --env-file=infra/langfuse/.env.cli apps/cli/src/main.ts tracking collect path/to/traces
node --env-file=infra/langfuse/.env.cli apps/cli/src/main.ts tracking collect s3://my-bucket/traces --watch
```

Without `--watch` it loads every new file once and ends. With `--watch` it looks again about every minute until you press Ctrl-C. The file being sent at that moment is finished first, which takes a minute at most.

## Where the files are

| Written as | Means |
| --- | --- |
| `path/to/folder` | A plain folder, for example one on a shared drive. |
| `s3://bucket/folder` | S3-style storage: AWS, Cloudflare R2, MinIO and others. A folder in the bucket is required, and nothing outside it is listed or read. |

Always write a plain folder the same way: a path through a link counts as another storage, and its files would be loaded again. If another program copies files into the folder, it must write under another name first and rename at the end, as rsync and Syncthing do. A half-copied file is taken for one that holds no trace, and is not read again.

## Settings

| Variable | Meaning |
| --- | --- |
| `BRIEFRENDER_TRACE_STORE` | The storage, when the command does not name it. |
| `BRIEFRENDER_TRACE_STORE_REGION` | The bucket's region. Unset means the one in your AWS settings. Cloudflare R2 uses `auto`. |
| `BRIEFRENDER_TRACE_STORE_ENDPOINT` | The address of a provider other than AWS. Unset means `AWS_ENDPOINT_URL_S3`, then `AWS_ENDPOINT_URL`, then AWS itself. Use an `https://` address: over `http://` the traces travel unencrypted. |
| `BRIEFRENDER_TRACE_STORE_PATH_STYLE` | `1` puts the bucket's name into the path of the address, which MinIO usually needs. |
| `LANGFUSE_BASE_URL`, `LANGFUSE_PUBLIC_KEY`, `LANGFUSE_SECRET_KEY` | The Langfuse server to load into. An address in Langfuse's cloud is refused, as for a run. |
| `XDG_STATE_HOME` | The folder for the collector's own list. Unset means `.local/state` in your home folder. |

There is no setting for a storage key. Amazon's library looks for your sign-in itself, in the places the `aws` command uses, so short-lived sign-ins work. For another provider, put its key in a profile there and name it in `AWS_PROFILE`. Briefrender never stores or prints a key.

If tracking is turned off, the collector does nothing and says so.

## What the laptop may do

The laptop needs to list one folder of the bucket and read the files in it, and nothing else. In AWS's words that is `s3:ListBucket`, limited to the prefix `traces/`, and `s3:GetObject` on `traces/*`. The server needs only `s3:PutObject` on `traces/*`. Give neither the right to delete.

## When the laptop was asleep

Nothing is lost while the files are still in the storage. The collector loads everything it has not loaded yet, in the order of the file names, which begin with the time of saving. The files hold the original start and end times, so Langfuse shows a run at the time it happened, not when it was loaded.

These states are normal, and pass:

| State | One round ends with | With `--watch` |
| --- | --- | --- |
| The storage sign-in is missing or has expired | exit code 3 | Says so once, waits, and goes on after you have signed in again. |
| Langfuse is off or busy | exit code 4 | Says so once, waits, and catches up. |
| The storage cannot be reached or refuses | exit code 1 | The same. |
| Langfuse does not accept the keys, or something else answers at its address | exit code 1 | The same. |

Exit code 0 means that everything new was loaded. Exit code 1 also stands for a file that was set aside in this round, and 2 for a wrong command line. A sign-in kept in environment variables cannot be renewed while the collector runs; start it again.

One file that makes Langfuse answer with an error of its own (HTTP 5xx) every time holds up the files after it. Nothing is lost, but you would have to remove that file from the storage.

## Why nothing is loaded twice

Langfuse does not reliably remove repeats, so the collector keeps a list of the files it has dealt with. The list is on the laptop, never in the storage; the command prints its path when it starts. Each pair of storage and Langfuse address has its own.

- Every name in the storage is compared with the list. A file that arrives late is loaded even if its name is older than the last one.
- Names that have left the storage are removed from the list, so it stays small. If the storage looks completely empty, nothing is removed, because a drive that is not connected looks the same.
- A file that Langfuse rejects for good, that is too large (over 32 MB) or that holds no trace is reported, put on the list and not tried again.
- If Langfuse keeps only part of a file, the command says how many records are missing. The file is not sent again, because the other part would then be there twice.

**One file can still be loaded twice** if the collector is killed, or the laptop loses power, after Langfuse took the file and before the list was written. The same happens if Langfuse took the file but its answer did not arrive within a minute.

If you empty your Langfuse server or make a new project at the same address, the list does not know. Delete the list to load everything that is still in the storage again.

Only one collector can work with a list at a time. A second one is refused. After a crash or a power loss the lock file may be left behind; the message names the file to delete.

## Files are deleted by the storage, not by Briefrender

Neither the server nor the collector ever deletes a file. Give the storage a rule that does, for example after 30 days:

- applies to: names that begin with `traces/`
- action: delete the file
- when: 30 days after it was made

Most providers call this a lifecycle rule or an expiry rule and have a page for it. In a bucket that keeps old versions, the rule must also delete those. A plain folder has no such rule, so clean it up yourself. A laptop that is asleep for longer than this time misses the files that expired.

With `BRIEFRENDER_TRACE_CONTENT=1` the files hold the full prompts and replies, and so the deck's text. Everyone who can read the storage can then read the deck.
