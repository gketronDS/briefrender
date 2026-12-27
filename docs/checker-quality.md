# How good are the checks themselves?

A score is only worth something when the check behind it is right. So we show each check narrations that are already marked right or wrong, and count.

```bash
npm run measure-checks   # free
```

- **Recall:** of the wrong narrations, how many does the check catch?
- **False alarms** (false-positive rate): of the right narrations, how many does it stop for nothing?
- **Precision:** when it raises an alarm, how often is it right?

Precision depends on the mix. More than half of our examples are wrong. We do not know how many real narrations are, so the command also works out precision for an assumed 1 in 10, with the same mix of errors.

## The fact check today

The fact check gives one verdict for a whole plan, so the result depends on what else is in the plan. We measure twice: with the narration as the only scene, and as one of eight scenes while the other seven read their slides out word for word. The second is a kind setting, and real plans lie somewhere between. In both, the narration cites its evidence, as the planner asks for.

| | The only scene | One scene of eight |
|---|---|---|
| Wrong narrations caught (recall) | 7 of 34 (21%, probably 10% to 37%) | 3 of 34 (9%, probably 3% to 23%) |
| Right narrations stopped (false alarms) | 8 of 25 (32%, probably 17% to 52%) | 2 of 25 (8%, probably 2% to 25%) |
| Alarms that were right (precision) | 7 of 15 (47%) | 3 of 5 (60%) |
| The same if 1 narration in 10 is wrong | 7% | 11% |
| Narrations it did not compare | 31 of 59 | 31 of 59 |

**The fact check catches few wrong narrations, and an alarm says little about whether a narration is wrong.** It mostly reacts to other words and to facts left out. It catches no swapped label and no wrong unit, and 1 of 7 wrong numbers. So its result must not be used as a score for truth, and it cannot decide a comparison. [fact-check.md](fact-check.md) explains why it works this way.

A narration that was not compared counts as missed or as let through, because the check found nothing in it. The `check` command itself also fails when it could compare nothing in the whole plan. For a plan of one scene it therefore exits with 1 on 25 of the 34 wrong narrations and on 21 of the 25 right ones.

Without citations the check looks at every sentence. It then catches more (12 and 7 of 34) and stops more right ones too (15 and 4 of 25).

## What these counts cannot tell

- The 59 narrations are made up, and an AI wrote and marked them. A second AI marked them without seeing the first marks and agreed on all 59, with doubts about two. Two AIs can share a blind spot: a person still has to go over them.
- They were written to try out known kinds of errors. Nobody knows yet how often a model makes each kind.
- Narrations about one element are related, so the real ranges are wider than those printed.

## Adding examples

Add narrations to `apps/orchestrator/experiments/narration-examples.ts` and raise `NARRATION_EXAMPLES_VERSION`. Never change a mark because a check gets it wrong. The best new examples are errors that a person found in a real narration, retold with made-up names and numbers: customer text does not belong in this repository.

An AI judge will be measured with the same examples before anybody relies on it.
