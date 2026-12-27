# Tracking of plan runs

The `plan` command keeps a record ("trace") of each run in [Langfuse](https://langfuse.com), an open-source tool for looking at model requests. A trace shows the four planning steps and, under each step, the model requests it made: which model, how many tokens, what it cost, how long it took and whether it failed.

Tracking is on by default, and it goes to a Langfuse server of your own: this machine (`http://localhost:3000`), unless you name another address. Nothing goes to Briefrender's authors, and nothing goes to Langfuse's cloud unless you allow that on purpose. A run on a machine that cannot reach your server can save its records in a storage of yours instead; see [collecting-traces.md](collecting-traces.md). If you have set up neither, nothing is recorded or sent; the run goes on and prints one line that says so.

## Turn it off

There is one place to choose, for the user signed in on this computer:

```
npm run cli -- tracking off
npm run cli -- tracking on
npm run cli -- tracking status
```

The choice is kept in a small settings file of your own, `~/.config/briefrender/settings.json` (or `briefrender/settings.json` in the folder that `XDG_CONFIG_HOME` names). `status` says what the choice is and where that file is.

The choice belongs to that one folder. A run started with another `HOME` or `XDG_CONFIG_HOME`, for example by cron or with `sudo`, looks in another folder and has a choice of its own; run `tracking status` in the same way to see which one it follows. Other users of the computer, and your other computers, have a choice of their own. A container has one too, and forgets it unless you keep that folder.

Turned off means that no Langfuse library is loaded, no connection is made and the other tracking settings are not even checked. It stops the recording of runs you start from then on. It does not delete what was recorded earlier; you can do that on your Langfuse server.

`DO_NOT_TRACK=1`, a signal many programs share, also turns tracking off while it is set, whatever the file says. `status` tells you when that is the reason. (`status` cannot see a variable that only the `plan` command gets, such as one in a file named with `--env-file`.)

If the settings file is damaged or may not be read, the run stops before anything is sent, with one sentence that names the file and says what to do. It is never taken as on. Usually `tracking off` (or `on`) writes the file again. When its other settings cannot be read, a copy of the old file is kept beside it where the system allows it, named `settings.json.unusable-` and a random ending. The command names the copy, or says that none could be kept. Where writing it again cannot work, the sentence says what to change first: a link in the path that leads nowhere, a folder that may not be opened, or a folder in the file's place. Without a home folder (neither `HOME` nor `XDG_CONFIG_HOME` is set to a full path, or `XDG_CONFIG_HOME` is not set to one and the folder that `HOME` names does not exist) there is no choice to read, so a run that would be recorded stops as well. But when the folder that `XDG_CONFIG_HOME` names is missing (for example on a disk that is not connected), that counts as no choice made, so tracking is on.

Earlier versions had a `--no-tracking` flag and a `BRIEFRENDER_TRACKING` variable. Both are gone. A run that still gets the flag, or that finds the variable while tracking is on, stops and names the command above. `status` says so too when it finds the variable.

## What is recorded

For each model request: the stage, its label (an element or scene id such as `el_1_2` or `scn_02`), which gateway answered (`anthropic` or `free-stand-in`), the id and version of the prompt it used (such as `plan.outline`, `1.0.0`), the model, the output token limit, the tokens used, the cost in dollars, whether the reply came from the cache, whether it worked, the error code if it did not, and the start and end times. Element ids are sent as labels even when the text is not, so if you write a `deck.json` by hand, do not put words you want to keep private in its ids.

For each step: its name, its times, the error code if it failed, LangGraph's own labels for the step, and what it did, in numbers:

| Step | Numbers |
| --- | --- |
| annotate | `units`, `elements`, `annotated_elements` (those that got evidence or an analysis), `featurable_elements` |
| outline | `scenes`, `dropped_units`, `featured_elements`, `requested_scenes` (how many the model asked for, before the rules changed the list) |
| narrate | `scenes`, `words`, `cited_evidence_spans`, `retried_scenes`, `scenes_with_dropped_citations` (those that still cited unknown evidence after the retry). `words` is counted before assemble, which may shorten the text, so the plan can hold fewer |
| assemble | `scenes`, `total_duration_seconds`, `notes` |

They are metadata of the step in Langfuse, so you can filter by them. A step that failed or was interrupted has none.

On every record of a run: the environment, `stand-in` or `paid`, and a session id, which groups the runs of one output folder. The id is random and says nothing about the deck, the folder or you. The first recorded run writes it to `trace-session.json` in the output folder; a run that is not recorded writes no such file. A copy of the folder has the same id, so its runs are grouped with those of the original. Delete the file to start a new session. If it is damaged, is a link or cannot be written, the run goes on with an id of its own.

Each record also names the program (`briefrender`) and the tracing libraries with their versions.

A reply from the cache is shown with the tokens it used when it was first fetched, and a cost of 0. `--preview` sends nothing and is not recorded.

## What is not recorded

- The deck, the plan, the prompts and the replies, unless you set `BRIEFRENDER_TRACE_CONTENT=1`. Evaluation runs are different; see the next section.
- What a step read or produced, whatever the settings. Its numbers are the only thing recorded about it.
- The name or path of the output folder.
- Error messages. Only the code is sent, because a message can quote the deck.
- Your model provider's key.
- Text from variables meant for other programs' traces, such as `LANGFUSE_RELEASE`, `LANGFUSE_TRACING_ENVIRONMENT` and `OTEL_RESOURCE_ATTRIBUTES`. They are ignored.

With `BRIEFRENDER_TRACE_CONTENT=1` each request's full prompt and reply are recorded as well. The prompts contain the deck's text, so everyone who can open the Langfuse project can then read the deck. The steps never carry text; look at the requests under them.

## Evaluation runs

`npm run evaluate -- <dataset> --stand-in` ([Test datasets](test-datasets.md)) follows the same choice and the same settings. When tracking is off, or neither a server nor a trace storage is set up, it runs unrecorded and does not mention tracking. When it is recorded, it first prints where the records go and the session's id.

- Each case is one trace, named `briefrender.evaluation_case`, with the plan (`briefrender.plan`), its steps and its requests under it.
- All cases of one evaluation are in one session, with a new random id each time. The environment is `evaluation`.
- The case's own record has this metadata: `dataset_id`, `dataset_version`, `case_id`, `case_version`, `needs_human_reader` (`true` when passing the checks is not enough and a person has to read the narration), `could_not_run`, and for each check (`plan_valid`, `citations_kept`, `must_cite`, `must_mention`, `must_not_say`, `duration_in_target`) `true` if it passed and `false` if it failed. A case that could not run has no checks but an error code. Why a check failed is only in the results file.

**The full prompts and replies of this repository's own evaluation cases are recorded without any setting**, because the cases are made up. This holds only for a case that the evaluation command itself read from the repository's datasets folder (`apps/orchestrator/evaluation/datasets/`, after following links) and whose `provenance` says `made_up` or `public`. Of an `anonymised` case, and of any case in a folder of your own, no text is recorded. `BRIEFRENDER_TRACE_CONTENT` changes neither. The command prints how many cases have their text recorded, and where. The `plan` command cannot use this exception. But inside the datasets folder the program believes what `provenance` says, so never call a customer's text `made_up`.

A run stops before the first case when the settings are refused (see "When something is wrong"), or when a LangSmith tracing variable is set while tracking is on. After Ctrl-C, what was not sent yet is lost.

## Set up your own server

The folder `infra/langfuse` starts a Langfuse server on this machine with Docker Compose.

**It has not been started yet.** The tests check the files, and `docker compose config` accepts them, but nobody has run these containers. If one does not start, `docker compose logs` in that folder says why.

1. Install Docker with Docker Compose. Langfuse and its databases want at least 4 CPU cores, 16 GB of memory and 100 GB of disk, says Langfuse.
2. Make the passwords and keys. This is done once and overwrites nothing:

   ```
   node infra/langfuse/make-env.ts
   ```

   It writes two files that Git ignores and only you can read: `infra/langfuse/.env` for the server and `infra/langfuse/.env.cli` for the `plan` command. It shows no secret. Treat both files like passwords. If your shell already has a variable with a name from `infra/langfuse/.env`, such as `POSTGRES_PASSWORD`, Docker Compose uses that value instead of the file's, so unset it first.
3. Start the server. The first start downloads the images and takes a few minutes:

   ```
   cd infra/langfuse
   docker compose up -d
   ```

   Langfuse creates the project "Briefrender", its keys and your sign-in by itself.
4. Go back to the repository's folder and make a free run that reads the keys from the file:

   ```
   node --env-file=infra/langfuse/.env.cli apps/cli/src/main.ts plan path/to/output-folder --stand-in
   ```

   This is `npm run cli -- plan …` with the file loaded first. The keys reach this one command only, and do not end up in your shell's history. A variable that is already set in your shell wins over the file. A real run (`--confirm-cost`) is recorded the same way.
5. Open <http://localhost:3000> and sign in as `owner@example.com`. The password is `LANGFUSE_INIT_USER_PASSWORD` in `infra/langfuse/.env`. The newest trace is named `briefrender.plan`; inside it are the steps annotate, outline, narrate and assemble, with the requests under them.

The first line the run prints says where the trace goes and whether it carries text:

```
Tracing this run to http://localhost:3000 (prompt and reply text are not included). To turn tracking off, run: npm run cli -- tracking off
```

`docker compose down` in `infra/langfuse` stops the server and keeps the traces. `docker compose down --volumes` deletes them all. The databases keep the passwords of their first start, so if you want new ones, delete the volumes and both `.env` files together.

The server can be reached from this machine only, and its telemetry is off. Its web page still asks langfuse.com whether a newer version exists, sending the version number; Langfuse has no setting for that.

The compose file is based on Langfuse's own (version 4.105.0, MIT licence, see `infra/langfuse/LICENSE-langfuse`). Its first lines list what was changed.

Every image has an exact version except MinIO, the file store. For MinIO Langfuse uses an image from Chainguard without naming a version, and this file does the same (`cgr.dev/chainguard/minio:latest`). Its registry could not be reached when this was written, so nobody has checked that the image can be downloaded, and no exact version could be filled in. Once the server works on your machine you can fix the version yourself. This prints the image's exact name, ending in `@sha256:…`:

```
docker image inspect --format '{{index .RepoDigests 0}}' cgr.dev/chainguard/minio:latest
```

Put that name in the `image:` line under `minio:` in `docker-compose.yml`.

### Use a server you already have

Create a project and API keys in it, then set the three `LANGFUSE_…` variables below. If the server is on another machine, use an `https://` address: over `http://` the keys and the traces travel unencrypted. If its certificate comes from your own authority, name that authority's file in `NODE_EXTRA_CA_CERTS`. Use a current version of Langfuse, because traces are sent to its OpenTelemetry endpoint (`/api/public/otel`), which old versions do not have.

## All the settings

Whether runs are recorded at all is chosen with `npm run cli -- tracking on` or `off`, not here (see "Turn it off"). These variables say where a recorded run goes and what is in it.

| Variable | Meaning |
| --- | --- |
| `DO_NOT_TRACK` | `1` turns tracking off while it is set. Shared with other programs. |
| `LANGFUSE_PUBLIC_KEY`, `LANGFUSE_SECRET_KEY` | The project's keys. With neither set, nothing is sent. |
| `LANGFUSE_BASE_URL` | The address of your server. Unset means `http://localhost:3000`. |
| `BRIEFRENDER_TRACE_STORE` | A folder or `s3://bucket/folder` in which runs save their records when no keys are set. See [collecting-traces.md](collecting-traces.md), also for the settings that belong to it. |
| `BRIEFRENDER_TRACE_CONTENT` | `1` also records the prompt and reply text of `plan` runs. Any other value leaves it out. |
| `BRIEFRENDER_TRACING_ALLOW_CLOUD` | `1` allows an address at `langfuse.com`. Without it such an address is refused. |

## When something is wrong

With no keys and no trace storage set, the run is not recorded and says so:

```
Nothing is recorded about this run: no tracking server is set up. docs/tracing-with-langfuse.md shows how to set up your own. To turn tracking off, run: npm run cli -- tracking off
```

A setup that was begun but cannot work is refused before anything is sent, with one sentence: one key without the other, a key with a space or an invisible character in it, an address that is not a plain `http://` or `https://` one, or an address in Langfuse's cloud.

Once a run has started, tracking cannot make it fail, and it writes the same `plan.json` as a run without tracking. Traces are sent while the run goes on and once more at the end. After Ctrl-C this last delivery happens only for a paid run, where what was still in progress is marked "The run ended before this finished."; a stand-in run stops at once, and what it had not sent yet is lost. If anything was lost, at any point of the run, the command prints one line at the end and exits as it would have:

```
The trace of this run could not be sent to http://localhost:3000 (HTTP 401). The run itself is not affected.
The trace of this run is incomplete: 2 of its 16 records could not be sent to http://localhost:3000 (HTTP 400). The run itself is not affected.
```

A record is one step or one request. `HTTP 401` means the server did not accept the keys. The other reasons in brackets:

- "The server could not be reached": no connection was made.
- "The batch could not be delivered": the connection failed on the way, or the server stayed too busy to take the traces.
- "The server rejected them": the server answered, and said that it did not keep these records.
- "The answer was not one a Langfuse server gives": something else is listening at this address. A program that also answers in JSON cannot be told apart, so if a run is missing in Langfuse without such a line, check the address.
- "No answer in time": see the next sentence.

 A server that does not answer holds up the end of the command for at most 10 seconds.

LangSmith is a different service, run by a third party. The command refuses to plan while a LangSmith tracing variable is set; Langfuse does not use those variables.

## Not built yet

Experiments and scores in Langfuse come later. An evaluation's traces are not linked to the dataset that `--push` makes; look for the case by its `case_id`.
