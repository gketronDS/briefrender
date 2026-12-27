# Collecting traces from another machine

Langfuse can run on your laptop while the plan runs happen on a server. The server cannot send its traces to a laptop that is asleep, so it saves them as files in a storage both can reach. A small program on the laptop, the collector, loads the new ones into Langfuse.

```
plan run on the server  →  storage (a folder or a bucket)  →  collector on the laptop  →  Langfuse on the laptop
```

The server never needs the address or the keys of your Langfuse. The laptop is never reached from outside: it does all the asking.

**What has never been tried:** a real bucket at any provider, and a real Langfuse server. The tests use plain folders, a small stand-in for S3 storage and a stand-in for Langfuse, all on one machine. Addresses with the bucket's name in front of the host name (everything but path style), and sign-in by single sign-on, have not been tried either.

## Save the runs on the server

On the server, set `BRIEFRENDER_TRACE_STORE` to the storage and no `LANGFUSE_…` keys:

```
BRIEFRENDER_TRACE_STORE=s3://my-bucket/traces npm run cli -- plan path/to/output-folder --stand-in
```

The first line then says where the records go and whether they carry text:

```
Saving the trace of this run to s3://my-bucket/traces/ at AWS (prompt and reply text are not included). To turn tracking off, run: npm run cli -- tracking off
```

- With `LANGFUSE_…` keys set, the run sends its traces to Langfuse itself and saves nothing. So the laptop may set `BRIEFRENDER_TRACE_STORE` for the collector and still record its own runs directly.
- Your choice counts here too. After `tracking off`, or with `DO_NOT_TRACK=1`, nothing is saved and no folder is made. If the choice cannot be read, or the server has no home folder to look in, a `plan` run or an evaluation stops with one sentence before it plans anything. A service often runs without `HOME`, so set it.
- A place that can never work stops them as well: a wrong address, something that is not a folder, no region. A storage that is only out of reach does not, because tracking must not make a run fail.
- If records could not be saved, the run says so in one line at the end, with the reason, and is not affected. Those records are lost; they are not tried again later.

```
The trace of this run could not be saved. The sign-in for the trace storage s3://my-bucket/traces/ at AWS is missing or has expired; sign in again. The run itself is not affected.
```

### Check and render

When the plan was written by a recorded run, `check` and `render` save their counts in the same storage, in one small file each, and never any text (see [What the check matched, and how much was changed](tracing-with-langfuse.md#what-the-check-matched-and-how-much-was-changed)). They do so whether that run was saved or sent. Tracking never stops these two: where a `plan` run would stop, for example because the place can never work, they do their work, save nothing and print one line that says why. If the counts are lost later, the line says that:

```
The counts of this check could not be saved. The sign-in for the trace storage s3://my-bucket/traces/ at AWS is missing or has expired; sign in again. The check itself is not affected.
```

### Paid voice runs

A paid ElevenLabs run, from the `voice` command or the script editor page (`script` or `app`), saves its cost in the same storage, in one small file and without any text. Unlike `check` and `render` it does so also when no recorded run wrote the plan (see [What a paid voice run cost](tracing-with-langfuse.md#what-a-paid-voice-run-cost)). Tracking does not stop it either: if the place can never work, the voice run goes on and one line says why nothing is recorded. If the cost is lost later, the line says that:

```
The cost of this voice run is missing from the trace: its records could not be saved. The sign-in for the trace storage s3://my-bucket/traces/ at AWS is missing or has expired; sign in again. The voice run itself is not affected.
```

### Evaluation runs

`npm run evaluate -- <dataset> --stand-in` ([Test datasets](test-datasets.md)) saves its records in the same storage under the same rules. **Its files hold the full prompts and replies of the made-up and public cases in the repository's own datasets folder, without `BRIEFRENDER_TRACE_CONTENT`.** They hold no text of `anonymised` cases, nor of any case in a folder of your own, and that setting does not change it. The command prints how many cases have their text saved, and where. See [Evaluation runs](tracing-with-langfuse.md#evaluation-runs).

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

Always write a plain folder the same way: a path through a link counts as another storage, and its files would be loaded again. The same holds for the Langfuse address (`localhost` and `127.0.0.1` count as two servers) and for another `XDG_STATE_HOME`, which is another place for the list. If another program copies files into the folder, it must write under another name first and rename at the end, as rsync and Syncthing do. A half-copied file is taken for one that holds no trace, and is not read again.

## Settings

| Variable | Meaning |
| --- | --- |
| `BRIEFRENDER_TRACE_STORE` | For `plan`, `check`, `render`, a paid `voice` run and `npm run evaluate`: where to save, when no Langfuse keys are set. For `tracking collect`: the storage to load from, when the command does not name it. |
| `BRIEFRENDER_TRACE_STORE_REGION` | The bucket's region. Unset means the one in your AWS settings. Cloudflare R2 uses `auto`. |
| `BRIEFRENDER_TRACE_STORE_ENDPOINT` | The address of a provider other than AWS. Unset means AWS itself. This is the only setting that names another server: `AWS_ENDPOINT_URL`, `AWS_ENDPOINT_URL_S3` and `endpoint_url` in an AWS profile are not used. Use an `https://` address: over `http://` the traces travel unencrypted. |
| `BRIEFRENDER_TRACE_STORE_PATH_STYLE` | `1` puts the bucket's name into the path of the address, which MinIO usually needs. |
| `LANGFUSE_BASE_URL`, `LANGFUSE_PUBLIC_KEY`, `LANGFUSE_SECRET_KEY` | The Langfuse server to load into. An address in Langfuse's cloud is refused, as for a run. |
| `XDG_STATE_HOME` | The folder for the collector's own list. Unset means `.local/state` in your home folder. |

There is no setting for a storage key. Amazon's library looks for your sign-in itself, in the places the `aws` command uses, so short-lived sign-ins work. For another provider, put its key in a profile there and name it in `AWS_PROFILE`; the provider's address goes into `BRIEFRENDER_TRACE_STORE_ENDPOINT`, not into the profile. Briefrender never stores or prints a key.

The collector follows the same choice as `plan` (`npm run cli -- tracking off`, or `DO_NOT_TRACK=1`). When tracking is off, or the choice cannot be read, it loads nothing, says so and ends with exit code 1. With `--watch` it looks at the choice before every round, so turning tracking off also ends a collector that is already running.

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

Exit code 0 means that everything new was loaded, apart from files that an earlier round has reported. Exit code 1 also stands for a file that was set aside in this round, and 2 for a wrong command line. A sign-in kept in environment variables cannot be renewed while the collector runs; start it again.

## When the drive of the trace folder does not answer

A trace folder may be on a network drive, and such a drive can stop answering without an error. `check`, `render` and a paid `voice` run look at the folder after their own work. After 10 seconds without an answer they give up and say, for example, "This voice run is not recorded: the trace storage … did not answer in time." If the drive stops only while the records are being written, the line says that they could not be saved.

The process can still stay after that line, also for `script` and `app` when you end them. The operating system has not given up the file call, and Node cannot end before it does. The process ends, with the command's own exit code, when the drive answers or the system gives up. Ctrl-C may not end it; `kill -9 <process id>` normally does, and a script that waits for the command then sees that instead of the exit code. Nothing you paid for is lost: the audio, `voice-cost.json`, the plan and the video were written before. Only the record in the trace is missing.

`plan` and `npm run evaluate` look at the folder before they send or pay for anything, and have no such limit: they wait there until the drive answers.

To avoid this, save to a folder on the computer's own disk and let another program copy the files, or use S3-style storage.

## When one file fails

Langfuse may answer one file with an error of its own (HTTP 5xx) again and again, or the storage may list a file and not hand it over, for example because another user owns it. After such a failure the round ends, because the server or the storage itself may be in trouble. The next round begins with the other files and tries the failed one last, so it cannot hold up the rest.

When this has happened to a file in three rounds in which another file was loaded, the command names it once. From then on it no longer ends a round. It is not forgotten: every round tries it again, last, until it is loaded or leaves the storage. As long as no other file arrives, the command cannot tell such a file from a server in trouble, and says that Langfuse cannot take traces or that the file could not be read.

### Sent, but no answer

If no connection to Langfuse was made, nothing was sent, and the file simply waits. It is different when the file was sent and the connection then broke, no answer came within a minute, or a proxy answered HTTP 502 or 504. Langfuse may have recorded the file, and each new try may add a copy.

So before the next round sends anything, it asks Langfuse whether it is there (`/api/public/health`, without your keys). While it is not, nothing is sent. A file that was sent three times without an answer is set aside: the command says so once and does not send it again.

To load such a file after all:

1. Look in Langfuse for the run. The file's name begins with the time (UTC) at which it was saved. If the run is there and complete, you have nothing to do.
2. Otherwise copy that one file from the storage into an empty folder, and load that folder: `tracking collect path/to/that-folder`. It counts as a storage of its own, with its own list, so no other file is sent again.

## Why nothing is loaded twice

Langfuse does not reliably remove repeats, so the collector keeps a list of the files it has dealt with. The list is on the laptop, never in the storage; the command prints its path when it starts. Each pair of storage and Langfuse address has its own.

- Every name in the storage is compared with the list. A file that arrives late is loaded even if its name is older than the last one.
- Names that have left the storage are removed from the list, so it stays small. If the storage looks completely empty, nothing is removed, because a drive that is not connected looks the same.
- A file that Langfuse rejects for good, that is too large (over 32 MB) or that holds no trace is reported, put on the list and not tried again.
- If Langfuse keeps only part of a file, the command says how many records are missing. The file is not sent again, because the other part would then be there twice.

**One file can still be loaded twice** if the collector is killed, or the laptop loses power, after Langfuse took the file and before the list was written. If Langfuse takes a file and its answer never arrives, the file can be there up to three times (see "Sent, but no answer").

If you empty your Langfuse server or make a new project at the same address, the list does not know. Delete the list to load everything that is still in the storage again.

Only one collector can work with a list at a time; a second one is refused. The operating system keeps this lock on a file beside the list (its name ends in `.lock`) and lets go of it when the collector ends, however it ends. So after a crash or a power loss a new collector just starts, and you have nothing to delete. The empty file stays; leave it there. This needs a folder on the computer's own disk: a network drive may not support such locks.

Nothing starts the collector again after a restart of the laptop. Use what your system has for that, such as a login item or a service.

## Files are deleted by the storage, not by Briefrender

Neither the server nor the collector ever deletes a file. Give the storage a rule that does, for example after 30 days:

- applies to: names that begin with `traces/`
- action: delete the file
- when: 30 days after it was made

Most providers call this a lifecycle rule or an expiry rule and have a page for it. In a bucket that keeps old versions, the rule must also delete those. A plain folder has no such rule, so clean it up yourself. A laptop that is asleep for longer than this time misses the files that expired.

With `BRIEFRENDER_TRACE_CONTENT=1` the files of a plan run hold the full prompts and replies, and so the deck's text. Everyone who can read the storage can then read the deck. The files of `check` and `render` never hold text. The files of an evaluation hold the text of made-up and public cases even without it (see [Evaluation runs](#evaluation-runs)). A folder that Briefrender makes is open to its owner only; in a folder that was already there, the files get the usual permissions, so close that folder to others yourself.
