# Tracking of plan and story runs

The `plan` command keeps a record ("trace") of each run in [Langfuse](https://langfuse.com), an open-source tool for looking at model requests. A trace shows the four planning steps and, under each step, the model requests it made: which model, how many tokens, what it cost, how long it took and whether it failed. The [`story`](story-from-a-source.md) command keeps one too, described [below](#a-story-run); what this page says about turning tracking off, about the settings and about when something is wrong holds for both, except the check for LangSmith, which only `plan` needs.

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

On every record of a run: the environment, `stand-in` or `paid`, and a session id, which groups the runs of one output folder. The id is random and says nothing about the deck, the folder or you. The first recorded run writes it to `trace-session.json` in the output folder; a run that is not recorded writes no such file. A copy of the folder has the same id, so its runs are grouped with those of the original. Delete the file to start a new session. If it is damaged, is a link or cannot be written, the run goes on with an id of its own (a run of an [experiment](#runs-of-an-experiment) is stricter).

Each record also names the program (`briefrender`) and the tracing libraries with their versions.

Langfuse's `version` field says which version of Briefrender's code ran: the git commit, with `-changed` after it when tracked files differed from that commit. It is missing where git or its data is not there, as in a zip download or a Docker image. `check`, `render` and a paid voice run look it up before their work begins. Branch, tag, folder and user names are not recorded.

A reply from the cache is shown with the tokens it used when it was first fetched, and a cost of 0. `--preview` sends nothing and is not recorded.

### A story run

A run of `story` that proposes a story (`--stand-in` or `--confirm-cost`) is a trace of its own, named `briefrender.story`, with every model request under it: `briefrender.story.select` for each part of a long source, `briefrender.story.propose` (twice when it was asked again) and `briefrender.story.check`. The environment, the session of the output folder and what is recorded of a request are the same as for `plan`. The other uses of `story` send nothing and are not recorded.

When a story was made, `briefrender.story` has these numbers as metadata: `passages` (of the source), `passages_read` (by the writer), `points`, `statements`, `dropped` (texts taken out because the source does not support them) and `left_out` (topics the writer says it left out). Otherwise it has an error code instead: that of the request that failed, `nothing_supported` when nothing could be proven, or `stopped` after Ctrl-C. The source, its title, the audience, the outcome and the story are not on it.

Each story has a trace of its own, also when the app records the cost of a voice run at the same time. The trace is sent or saved when the story and its cost are written, which takes at most 10 seconds. If some of it does not arrive, a line says so; the story is not affected. Ctrl-C in that time ends only the waiting.

### What the check matched, and how much was changed

A trace of the plan run alone shows cost and speed, not what became of the draft. So when a plan was written by a recorded run, two later commands add an observation to that run's trace, under `briefrender.plan`, with the same session and environment. Both hold only numbers and one yes or no (`edited`), as metadata. **Neither says whether the draft was good.**

`check` adds `briefrender.check`, which says what a word-matching check did:

| Number | Meaning |
| --- | --- |
| `sentences_audited` | sentences whose words were compared with the evidence |
| `sentences_not_audited` | sentences that were not: all those of a scene that cites evidence, and those of one or two words |
| `checker_matched_claims`, `checker_unmatched_claims` | the audited sentences that share enough words with a piece of evidence, and those that do not |
| `questions_asked`, `questions_answered` | facts of the tables and charts that were looked for in the narration, and those found |
| `questions_not_answered`, `questions_unanswerable` | those not found, and how many of these no narration could state, because the cell or label is empty |
| `scenes`, `scenes_compared`, `scenes_not_compared` | all scenes, those where a sentence was audited or a question that has an answer was asked, and those where nothing was compared |
| `elements_differing`, `elements_not_compared` | elements whose evidence is not the deck's, and those that could not be compared with the deck |
| `checker_failures` | how many reasons the check had not to pass; 0 is a pass |
| `plan_revision` | the plan's revision when it was checked |

**Do not use these as a quality score.** The check matches words; it does not verify numbers, labels or years, so a matched claim can be false. In a review of 23 wrong narrations, comparing them caught 3, lowered a count for 2, and left no trace of the other 18; 14 of the 23 passed. Plans normally cite evidence in every scene, and then `sentences_audited` is 0: a scene counts as compared because a question was asked about its table or chart, although none of its sentences was. [The fact check](fact-check.md#what-it-cannot-do) lists what it misses. The Check button of the script editor page records nothing.

`render`, when it has written the video, adds `briefrender.result`. **It measures how much people changed the draft's narration**, not how good the video is.

| Number | Meaning |
| --- | --- |
| `draft_sentences` | sentences in the draft's narration |
| `kept_sentences` | those still in the same scene, word for word; spacing and order do not count |
| `rewritten_sentences` | in each scene, draft sentences that are gone and have a new sentence in their place: the smaller of the two counts |
| `removed_sentences`, `added_sentences` | what is left over after that: draft sentences with nothing in their place, and extra new ones |
| `edited` | `true` when an edit was saved since the draft, or a sentence is not as it was |
| `share_kept` | `kept_sentences` divided by `draft_sentences`, from 0 to 1; missing when `edited` is `false`, or when the draft had no sentence |
| `scenes`, `scenes_touched` | all scenes, and those with a sentence rewritten, removed or added |
| `plan_revision`, `times_edited` | the plan's revision, and how many edits were saved since the draft with `edit` or on the script editor page (`script` or `app`) |
| `seconds_since_draft` | from the draft to the end of the render |
| `render_number` | 1 for the first recorded render of this draft, then 2, and so on; use the highest one of a trace |

**No edit is missing data, not approval.** Nothing records whether anybody read the draft, so a render with `edited: false` says nothing about it, and has no `share_kept`. When you compare versions of a prompt, average `share_kept` over the edited drafts only and give the number of unedited ones beside it. Do not work out a share for those from `kept_sentences`: the version that was reviewed least would look best.

One changed comma makes a sentence a rewritten one, and a sentence moved to another scene counts as gone from the first and new in the second. A sentence split in two counts as one rewritten and one added; two joined into one count as one rewritten and one removed. The plan that is rendered is compared with the draft, so it does not matter how the words were changed. Sentences that changed while `times_edited` is 0 mean that `plan.json` was changed outside these two commands. It may also be another plan, for example an older one copied back, and then the numbers do not describe this draft.

To compare versions of a prompt, both observations also name the version of each prompt the plan run used: `plan_outline_version`, `plan_narration_version`, `annotate_chart_oneliner_version`, `annotate_table_summary_version`. Leave out the environment `stand-in`, whose drafts are filler. These observations come later than the run, so Langfuse may show the time from draft to video as the length of the whole trace; read the speed of a run on its `briefrender.plan` observation.

For this a recorded plan run writes `trace-draft.json` into the output folder: the ids of its trace, the prompt versions, the time, and the scene ids with a fingerprint (a short hash) of each sentence. The fingerprints and scene ids never leave your computer. They hide the words, but someone who has the file can test whether a sentence they guess was in the draft. The next plan run replaces the file, or removes it when that run is not recorded. `trace-renders.json` holds the number of the last recorded render. If you delete `trace-draft.json`, or it is damaged or a link, `check` and `render` record nothing. A copy of the folder adds to the same trace.

Both commands follow the choice made with `tracking on` or `off` when they are run. Unlike `plan`, they never stop because of tracking: where `plan` would refuse, they go on unrecorded and print one line that says why. Tracking changes neither their exit code nor `plan.json` or the video. Ctrl-C while the counts are being sent ends only the wait: the command had finished, and it keeps its own exit code. The counts may then be missing from the trace. With only a [trace storage](collecting-traces.md) set up, the counts are saved there instead of sent. There is one case in which the process stays: [a trace folder on a drive that does not answer](collecting-traces.md#when-the-drive-of-the-trace-folder-does-not-answer).

### What a paid voice run cost

A paid [ElevenLabs](choosing-a-voice.md#elevenlabs) run adds what it spent to the trace of the plan run that wrote the plan, so that one trace shows what the video cost: the model requests and the voice. This holds for the `voice` command and for the voice button of the script editor page, whether you opened it with `script` or in the [web app](web-app.md) (`app`). The free voices and the preview record nothing.

`briefrender.voice` describes the run in metadata: how it ended (`ok`, `failed` or `interrupted`), the model, the listed price, how many requests were approved, sent, saved, refused and uncertain, and the characters sent. Under it is one `briefrender.voice_request` for each request that was sent, with the model, the times, the outcome and the number of characters. A scene that reuses a saved clip sends nothing and is not listed.

| Outcome | Cost in Langfuse |
| --- | --- |
| `saved` | the characters times the listed price; it counts in the trace's total |
| `uncertain`: it may have been billed, but no audio was saved | none, because it is not known. What it may have cost is in `possible_further_cost_usd`, on the request and summed on the run, and is **not** in the trace's total |
| `refused` | 0 |

**The dollars are calculated by Briefrender, not reported by ElevenLabs.** They are the characters times the listed price before tax, the same amounts as in `voice-cost.json`. Credits included in your plan and discounts are not known here. Your ElevenLabs invoice decides.

ElevenLabs' documentation says that a reply names its cost in a `character-cost` header, but not in which unit. When it is there, the number is recorded as it came, as `reported_character_cost`, here and in `voice-cost.json`. It is not turned into dollars. **No real ElevenLabs reply has been seen yet**, so nobody knows whether the two numbers agree.

The characters are usage of a kind of their own, `characters`. They are not tokens. Langfuse may add up all kinds of usage of a trace; read the number of tokens on the model requests.

- If no recorded run wrote the plan (there is no usable `trace-draft.json`), the voice run is **a trace of its own**, named `briefrender.voice`, and stands apart from the planning costs. It has the session of the output folder, so the session still shows both. This can write `trace-session.json`.
- The environment is always `paid`, also under a plan by the free stand-in, because this money was spent. Leave out neither environment when you add up what a video cost.
- A run that failed, or that you ended with Ctrl-C, records what it had sent. Only a run whose process was killed records nothing; `voice-cost.json` still lists its requests.
- The cost is sent after the audio and `voice-cost.json` are written. The command waits at most 10 seconds to start recording and 10 more to send, and Ctrl-C ends the wait. The script editor page does not wait; only ending `script` or `app` does, for at most about 20 seconds. The process itself can stay longer in one case: [a trace folder on a drive that does not answer](collecting-traces.md#when-the-drive-of-the-trace-folder-does-not-answer). What there is to say about the recording is then in the terminal, not on the page.
- In the web app, paid runs of several videos can go on at once. Each cost goes into the trace of its own video.
- The choice about tracking works as for `check` and `render`: where `plan` would refuse, the voice run goes on unrecorded and one line says why.

### Runs of an experiment

A program that compares two versions can label the `plan` and `story` runs it starts, so that you find them together in Langfuse. It makes a new output folder for each attempt and puts `experiment-attempt.json` into it before the run. Without that file nothing here applies.

| Field | Meaning |
| --- | --- |
| `experiment_id` | a random id (UUID version 4), the same for all runs of the experiment; it is also the session id |
| `variant` | `baseline` or `candidate` |
| `case_id`, `case_version`, `case_sha256` | which test case, by name, version and hash; the name has at most 80 letters, digits and `_ . : / -` |
| `attempt` | 1 to 100 |
| `kind` | `real` for a paid run, `rehearsal` for the free stand-in |

All seven are copied onto every record of the run as metadata of the trace, under the same names. `check`, `render` and a paid voice run add them to their records too, when they add to the trace of such a run. They take them from `trace-draft.json`, not from this file.

To see an experiment in Langfuse, open the session with its id, or filter the traces by the metadata key `experiment_id`. Add `variant` or `case_id` to narrow it down. Leave out the environment `stand-in` to see only paid runs.

`plan` and `story` read the file before anything is sent, also when tracking is off, and stop with one sentence when:

- the file is damaged, too large or a link, or has a field missing or one too many;
- its `kind` does not fit the run;
- `trace-session.json` is there but is damaged or holds another id than `experiment_id`.

They also stop before anything is sent when tracking is set up but the recording of a `real` attempt cannot be started, for example after a broken installation. (`plan` then stops for every other run too; `story` goes on without a trace and says so.) With tracking off or not set up, a `real` attempt runs, costs money and is not recorded.

After a recorded run with this file, `trace-written.json` holds the id of its trace, as `{"trace_id": "…"}`, also when the run failed or a paid run was interrupted. **It names the trace that the run started. It does not prove that the server received it**: the last records are sent after the file is written. An earlier `trace-written.json` is removed once the run has accepted `experiment-attempt.json`. A run that was refused before it started may leave the earlier one in place, so trust the file only after a run that was not refused, or use a new folder for each attempt. If there is none after such a run, no trace is known. If the file cannot be written, one line says so and the run is not affected.

Run one command at a time in a folder. A `plan` and a `story` that run together write the same `trace-written.json`, and it names only one of the two traces.

A copy of the folder has the same labels. Delete `experiment-attempt.json`, `trace-session.json` and `trace-written.json` from it before you use it for something else.

## What is not recorded

- The deck, the source, the story, the plan, the prompts and the replies, unless you set `BRIEFRENDER_TRACE_CONTENT=1`. Evaluation runs are different; see the next section.
- Any sentence of the narration, or a fingerprint of one, with the numbers of `check` and `render`.
- Of a paid voice run: the spoken text or a hash of it, scene ids, file names, the voice id (the id of a cloned voice can point to a person), your ElevenLabs key, and the reason why a request failed. `BRIEFRENDER_TRACE_CONTENT=1` changes none of this.
- What a step read or produced, whatever the settings. Its numbers are the only thing recorded about it.
- The name or path of the output folder.
- Error messages. Only the code is sent, because a message can quote the deck.
- Your model provider's key.
- Text from variables meant for other programs' traces, such as `LANGFUSE_RELEASE`, `LANGFUSE_TRACING_ENVIRONMENT` and `OTEL_RESOURCE_ATTRIBUTES`. They are ignored.

With `BRIEFRENDER_TRACE_CONTENT=1` each request's full prompt and reply are recorded as well. The prompts contain the deck's text, or for `story` the source's, the audience and the outcome, so everyone who can open the Langfuse project can then read them. The steps and `briefrender.story` never carry text; look at the requests under them.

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
| `BRIEFRENDER_TRACE_CONTENT` | `1` also records the prompt and reply text of `plan` and `story` runs. Any other value leaves it out. |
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

`check` and `render` add only counts, so their line begins "The counts of this check could not be" or "The counts of this render could not be". After a paid voice run it begins "The cost of this voice run is missing from the trace".

A record is one step or one request. `HTTP 401` means the server did not accept the keys. The other reasons in brackets:

- "The server could not be reached": no connection was made.
- "The batch could not be delivered": the connection failed on the way, or the server stayed too busy to take the traces.
- "The server rejected them": the server answered, and said that it did not keep these records.
- "The answer was not one a Langfuse server gives": something else is listening at this address. A program that also answers in JSON cannot be told apart, so if a run is missing in Langfuse without such a line, check the address.
- "No answer in time": see the next sentence.

 A server that does not answer holds up the end of the command for at most 10 seconds.

LangSmith is a different service, run by a third party. The command refuses to plan while a LangSmith tracing variable is set; Langfuse does not use those variables.

## Not built yet

Langfuse's own experiments and scores come later; until then, runs of an experiment are only [labelled](#runs-of-an-experiment). An evaluation's traces are not linked to the dataset that `--push` makes; look for the case by its `case_id`.
