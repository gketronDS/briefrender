# Running an experiment

An experiment tries one version of Briefrender on a fixed set of cases, several times each, and
keeps everything that is needed to look into the result later. Only the `plan` step can be tried so
far. A paid run has not been made yet: all of this was tested with stand-in replies.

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
this commit, and the number of runs so far. If any of them changes, nothing is sent. So one approval
pays for one run, and a command that is given twice by mistake does not pay twice. A rehearsal is a
run too: rehearse first, then look at the price.

A paid run is refused while the code has changes that are not committed, because nobody could repeat
it. A rehearsal is allowed, and keeps the changes in `changes.diff`.

Ctrl-C ends the attempt under way and writes the record. Three failed attempts in a row end the run
as well: a wrong key would only fail again.

## The experiment folder

`experiment.json` holds the question and the cases; `experiment-file.ts` describes each field. Each
case names a folder beside it with `deck.json`, and `source.json` and `assets` if there are any.
Nothing else may be in there: an earlier plan or a saved reply would make each repeat a copy.

- Write the question down before the run, with the smallest change that would matter.
- `approved` is true only when a person approved what the case expects. Any other run is a trial,
  and its report says so.
- `content_in_traces` lets Langfuse keep the full prompts and replies. Only for made-up or public
  sources.
- `never_say` holds words that are wrong in any sentence. If a narration could rightly quote or deny
  them, leave them out and let a person decide.

Keep private sources, and the runs made from them, outside the repository.

## What a run leaves

`runs/<run id>/` in the experiment folder holds `record.json` with its fingerprint, a copy of
`experiment.json`, and one folder per attempt: the input, the plan, its costs, and what the command
printed. The command never sees what the case expects.

Costs are our own sums from the price list. What was really paid is on the provider's bill, so the
record leaves that open.

## Looking at the results

Words alone can show that something is missing or forbidden, never that a claim is right. The rest
is open until `review`: it shows a narration, asks whether each statement is said in it, and saves
the answers beside the record. It does not say which answer is wanted. It can be stopped and
continued.

To find out whether a change helped, run the same experiment on both versions, the second time with
`--candidate`, and compare them as in `docs/comparing-runs.md`.

## In Langfuse

Each attempt's folder holds `trace-session.json` and `experiment-attempt.json` for the tracing
code, which groups the traces by experiment. The record names the trace of each attempt in return.
Langfuse is for looking into one attempt. The record on disk is what counts.
