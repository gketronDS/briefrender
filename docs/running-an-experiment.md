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
npm run experiment -- langfuse <run folder>                               # scores for your Langfuse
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

`plan` and `story` send their traces to your own Langfuse when tracking is on, labelled with the
experiment, the variant, the case and the attempt
([Runs of an experiment](tracing-with-langfuse.md#runs-of-an-experiment)). `price` warns when tracking
is not on, because traces cannot be added later.
The results of a run come afterwards, with a command of their own:

```sh
npm run experiment -- langfuse <run folder>
```

It uses the same choice, address and keys as tracking, and sends nothing when tracking is off. It costs
nothing. **It was tested against a fake server only, never against a real Langfuse.** The server has to
be version 4.59.0 or later.

Run it again whenever you like, for example after a review: it replaces what it sent before.

### The scores on each trace

Langfuse averages scores with the same name, so the name says who judged. In a rehearsal every name
begins with `rehearsal / `: such a score says nothing about quality.

| Name | Meaning |
| --- | --- |
| `code / <evaluator> / <claim>`, `ai_judge / <evaluator> / <claim>` | an automatic mark: 1 is met, 0 is not met |
| `opinion / <evaluator> / <claim>` | what a judge thinks that may not decide yet |
| `person / <reviewer> / <claim>` | what a person decided. It stands beside the automatic mark and never replaces it |
| `summary / finished` | 0 when the attempt crashed. Look at this first: a crashed attempt has no marks, so it lowers no share |
| `summary / <who> / share_met` | the share of met claims among those that `code`, `ai_judge` or this person decided |
| `summary / <who> / decided`, `… / not_decided` | how many claims that share rests on, and how many it leaves out. `code` and `ai_judge` each count the claims that are the other's to judge as not decided, so with both kinds neither is ever complete |
| `summary / <who> / critical_failures` | critical claims that were not met. Missing when no critical claim was decided: that is not the same as no failure |
| `summary / <who> / critical_decided`, `… / critical_not_decided` | how many critical claims that number rests on, and how many it leaves out |
| `cost / model_estimated_usd`, `cost / model_at_most_usd`, `cost / model_paid_usd` | the three costs of the record. Do not add them up. The last is missing while the bill is not known |

The environment is `stand-in` or `paid`, as on the traces. Each score also holds, as metadata, the
variant, the kind of run, the commit, the case, the attempt and the run's id; a mark holds the
evaluator's version too. `case_approved` is `false` when nobody approved what the case expects: then
the run is a trial and no benchmark. A person's scores hold `was_blind`, which is `false` when that
person saw the version or the other marks in any of their reviews of the claim; for a summary, of any
claim in it. In a rehearsal the code may have had changes on top of that commit. An
undecided claim without an opinion gets no score of its own.

The reasons for a mark, comments, corrections, messages of failures, the question and what a case
expects are never sent, because they can quote a source. Read them with `show`. Claim ids and the
reviewer's name are sent, so keep private words and real names out of them; characters other than
letters, digits and `_ . -` in a reviewer's name become `_`, followed by a piece of a hash.

### Comparing two variants

Send both runs, the baseline and the candidate, then:

1. Open the session whose id is the `experiment_id`. It holds the traces of all runs of the experiment.
2. To see one variant alone, filter the list of traces by that session, by the metadata
   `variant` = `baseline` and by the environment `paid`. Then do the same with `candidate`.
3. Compare the same score names on both sides: `summary / finished` first. Then compare
   `summary / <who> / critical_failures`, only together with `critical_decided` and
   `critical_not_decided`, and `summary / <who> / share_met`, only together with `decided` and
   `not_decided`. A variant for which less was decided can look better than it is.
4. Add the metadata `case_id` to see where a difference comes from. Then look at the scores of the
   single claims, and open the traces.

If a variant was run more than once, its traces stand together in the session. The `run_id` and the
`commit` in the metadata of the scores tell those runs apart.

These numbers do not say whether a difference is more than chance: `compare-runs` does that, from the
records on disk. The command does not fill Langfuse's own pages for datasets and experiments.

### What to know

- An attempt without a trace, for example because tracking was off, is named by the command and is
  not in Langfuse. If it crashed, the version looks better there than it was.
- When two attempts of a record name the same trace, the command refuses the record and sends nothing.
- A score can arrive before its trace. It shows once the trace is there.
- When one reviewer answers the same claim twice in different ways, the later answer counts here,
  while `show` and `compare-runs` treat the claim as undecided.
- When a review is deleted, its scores stay in Langfuse until you delete them there.
- For a short while after a repeat, Langfuse may show an old and a new copy.

Langfuse is for looking into attempts. The record on disk is what counts.
