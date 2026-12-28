# Comparing two versions of Briefrender

A run is one version of Briefrender on a fixed set of test cases. It leaves one record. Two records
of the same experiment can be compared:

```sh
npm run compare-runs -- <folder of the baseline run> <folder of the candidate run>
```

`docs/running-an-experiment.md` shows how to make such a record. The claim judge has been tried with
stand-in replies only, never with a real model, and no command calls it yet.

## Three things that are kept apart

| What | Holds | Where |
| --- | --- | --- |
| Test case | the source, the task and the expected facts | `docs/source-cases.md` |
| Evaluator | how one claim is marked, with its own version | `claim-words.ts`, `claim-judge.ts` |
| Run record | what was tested, how, and what came out | `run-record.ts` |

Runs are compared only when the experiment, cases, evaluators, harness, question and number of
repeats are the same. If a case or an evaluator changed, both versions have to run again.

## What is in the folder of a run

- `record.json`: written once, never changed.
- `record.sha256`: its fingerprint. A record that was changed afterwards is refused.
- The files that the run made. The record holds a fingerprint of each.
- `reviews/*.json`: what people thought, added later. See below.

A record lists every claim that each case asks for. An attempt that finished must have a mark for
each of them: `met`, `not_met` or `undecided`. So a claim that nobody checked shows up as open and
not as fine. An attempt that crashed stays in the record with its reason.

## Reading the report

The first lines give the verdict on the one question that was written down before the run.

| Verdict | Meaning |
| --- | --- |
| better, worse | the likely range of the change lies on one side of zero |
| about the same | the likely range is smaller than the smallest change that matters, at most 20 points |
| not enough evidence | too few unrelated cases to tell. It does not mean that nothing changed |
| blocked | a critical claim fails now, and no such failure is on record from before |
| no verdict | an attempt did not run, a critical claim of the candidate is still open, or people marked only one of the two runs |

Below the verdict stand the losses in other dimensions, and what differs between the versions.

- **Per dimension.** An attempt scores the share of its claims that it met, and 0 if it crashed.
  Repeats of one case are averaged and count once, and so do cases of one family.
  `docs/comparison-simulation.md` shows how large a change can be noticed with how many cases.
- **Claims that got worse or better.** How often each failed, and `where`: the first step after
  which the output stays wrong. "Or earlier" means that the step before it was not recorded.
- **Cost.** What the model, the judges, and voice and rendering cost by estimate, and what was
  billed. These are never added up.

A run marked as a rehearsal used stand-in replies. It says nothing about quality.

## How a claim is marked

1. **Words** (`claim-words.ts`). Code settles only what words can prove: a required name that is
   missing, or a forbidden sentence that is there.
2. **Meaning** (`claim-judge.ts`). Another model reads the narration. It may not be one that was
   tested, is not told which claims are wanted, and has to quote the narration. Each request holds
   two claims with a known answer. If it gets one wrong, none of its answers count. These two are
   easy: they stop a judge that answers at random, and do not show that a judge is good.
3. **People.** Everything else stays `undecided`.

Until the judge has been compared with people, its answers are opinions: they are written down as
`opinion`, and the mark stays `undecided`. When people mark the same claims, the report shows how
often the judge was right.

## Adding what a person thinks

Save a file in the `reviews` folder of the run:

```json
{
  "schema_version": 1,
  "run_id": "the run_id in record.json",
  "record_sha256": "the content of record.sha256",
  "reviewer": "owner",
  "reviewed_at": "2026-12-28T09:00:00Z",
  "was_blind": true,
  "marks": [
    {
      "case_id": "BR-EVAL-004",
      "attempt": 1,
      "claim_id": "json_default",
      "outcome": "not_met",
      "comment": "It names the old format.",
      "correction": "The default is JSON since version 2.",
      "video_seconds": 41
    }
  ]
}
```

A person's mark overrules the automatic one. If two people disagree, the claim is open again. Mark
the same claims in both runs, because people see more than code does.

The end of the report shows how often each evaluator found what people found, and every mark on
which they differed. Only blind marks count there: a person who saw the other marks may have followed
them. Whoever sets a judge to `mark` in the record vouches for that comparison; code cannot check it. `docs/checker-quality.md` explains these numbers.
