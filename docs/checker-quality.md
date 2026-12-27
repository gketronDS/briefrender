# How good are the checks themselves?

A score is only worth something when the check behind it is right. So we show each check narrations that are already marked right or wrong, and count.

```bash
npm run measure-checks   # free
```

- **Recall:** of the wrong narrations, how many does the check catch?
- **False alarms** (false-positive rate): of the right narrations, how many does it stop for nothing?
- **Precision:** when it raises an alarm, how often is it right?

Precision depends on the mix. More than half of our examples are wrong; in real narrations far fewer are. So the command also works out precision for 1 wrong narration in 10.

## The fact check today

| | Cites its evidence, as the planner asks | Cites nothing |
|---|---|---|
| Wrong narrations caught | 7 of 34 (21%, probably 10% to 37%) | 12 of 34 (35%, probably 21% to 52%) |
| Right narrations stopped | 8 of 25 (32%, probably 17% to 52%) | 15 of 25 (60%, probably 41% to 77%) |
| Alarms that were right | 7 of 15 (47%) | 12 of 27 (44%) |
| The same if 1 narration in 10 is wrong | 7% | 6% |
| Nothing was compared | 31 of 59 | 0 of 59 |

**On these examples an alarm says nothing about whether the narration is wrong**: right narrations are stopped at least as often as wrong ones. It mostly reacts to other words and to facts left out. It catches no swapped label and no wrong unit, and 1 of 7 wrong numbers. So its result must not be used as a score for truth, and it cannot decide a comparison. [fact-check.md](fact-check.md) explains why it works this way.

## What these counts cannot tell

- The 59 narrations are made up, and an AI wrote and marked them. A person still has to go over the marks.
- They were written to try out known kinds of errors. Nobody knows yet how often a model makes each kind.
- Narrations about one table are related, so the real ranges are wider than those printed.

## Adding examples

Add narrations to `apps/orchestrator/experiments/narration-examples.ts` and raise `NARRATION_EXAMPLES_VERSION`. Never change a mark because a check gets it wrong. The best new examples are errors that a person found in a real narration, retold with made-up names and numbers: customer text does not belong in this repository.

An AI judge will be measured with the same examples before anybody relies on it.
