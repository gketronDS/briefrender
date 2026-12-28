# Running an experiment

An experiment tries one version of Briefrender on a fixed set of cases, several times each, and
keeps everything that is needed to look into the result later. Two steps can be tried so far: `plan`
and `story`. A paid run has not been made yet: all of this was tested with stand-in replies.

```sh
npm run experiment -- price  <experiment folder>                          # sends nothing
npm run experiment -- run    <experiment folder> --stand-in               # free rehearsal
npm run experiment -- run    <experiment folder> --confirm-cost <digest>  # costs money
npm run experiment -- review <run folder>                                 # asks you about each claim
npm run experiment -- show   <run folder>                                 # the report
```

## Before money is spent

`price` shows the expected and the highest cost of all attempts together, and ends with the command
that starts the run. The digest in it stands for exactly this price, these cases, this many repeats,
this question, this commit, and the number of approvals used so far. If any of them changes, nothing
is sent. A used approval is written down in `approvals/` before the first request, so a command that
is given twice by mistake does not pay twice. That holds for this folder: in a copy without
`approvals/`, the same approval would work again.

A paid run is refused while the code has changes that are not committed, because nobody could repeat
it. A rehearsal is allowed. It keeps the changes in `changes.diff`, but of new files only the names.

Ctrl-C ends the attempt under way and writes the record. A stopped run cannot be continued: a new one
pays for every attempt again. The run also ends when three attempts in a
row failed, or when the code changes, or git cannot tell, while it goes on: leave the folder of Briefrender alone until it
is done, and the experiment folder too. An attempt that takes longer than 15 minutes is ended and counts as crashed.

A crash counts against the version, whatever caused it. If the provider was down, look at the reason
of each crash before you believe a comparison.

## The experiment folder

`experiment.json` holds the question and the cases; `experiment-file.ts` describes each field. Each
case names a folder beside it with the input: `deck.json` for `plan`, and either `deck.json` or
`source.json` for `story`, with `assets` if there are any.
Nothing else may be in there: an earlier plan or a saved reply would make each repeat a copy.

- `command` is `{"name": "plan"}`, or `{"name": "story", "audience": …, "outcome": …}`.
- Write the question down before the run, with the smallest change that would matter.
- `approved` is true only when a person approved what the case expects. Any other run is a trial,
  and its report says so.
- `content_in_traces` lets Langfuse keep the full prompts and replies. Only for made-up or public
  sources.
- `never_say` holds words that are wrong in any sentence. If a narration could rightly quote or deny
  them, leave them out and let a person decide.

Keep private sources, and the runs made from them, outside the repository. A public experiment can
live in `experiments/<name>/`, where git ignores its runs and approvals, so that they are not
committed by mistake.

## What a run leaves

`runs/<run id>/` in the experiment folder holds `record.json` with its fingerprint, a copy of
`experiment.json`, and one folder per attempt: the input, the plan or story, the costs of a paid attempt, and what the command
printed. The command never sees what the case expects. `attempts.jsonl` is written as the run goes on,
in case the program is killed before it can write the record.

Costs are our own sums from the price list: what the known requests cost, and what it can be at most
if some failed without saying what they used. What was really paid is on the provider's bill, so the
record leaves that open.

## Looking at the results

Words alone can show that something is missing or forbidden, never that a claim is right. The rest
is open until `review`: it shows a narration, asks whether each statement is said in it, and saves
the answers beside the record. It does not say which answer is wanted. It can be stopped and
continued. A second person adds `--reviewer <name>`; use a role or a made-up name.

Review before you `show`. The report holds the marks of the evaluators, and only a person who has not
seen them can tell whether they are any good. `review` asks whether you know them or the version. If
you started the run yourself, you know the version, so only a second person can review it blind.

To find out whether a change helped, run the same experiment on both versions, the second time with
`--candidate` for `price` and `run`, and compare them as in `docs/comparing-runs.md`. If the code in
`apps/orchestrator/experiments` differs between them, the comparison is refused: both have to be
examined in the same way.

## In Langfuse

Both commands send their traces to Langfuse as always, when tracking is on. `price` warns when it is
not, because traces cannot be added later. Each attempt's folder also holds
`trace-session.json`, with which `plan` puts its traces of one experiment into one session, and
`experiment-attempt.json`. The tracing code does not read that second file yet: with it, it can label
each trace, and tell the record which trace belongs to which attempt.
Langfuse is for looking into one attempt. The record on disk is what counts.
