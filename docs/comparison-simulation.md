# How far a comparison can be trusted

Two versions of Briefrender never give exactly the same results, even when nothing changed. So a comparison needs a rule for what may be luck. The rule is in `apps/orchestrator/experiments/compare.ts`, and this page shows what it can and cannot find.

```bash
npm run simulate-comparison            # all the tables below; free, about 3 minutes
npm run simulate-comparison -- uneven  # one of them
```

The command makes up versions whose real difference is known, compares them with the real rule, and counts how often the verdict is right. The seed is fixed, so you get the same tables.

## What to remember

- **Ten cases show only large differences.** With 3 repeats each, a real improvement of 20 points is found about 1 time in 4 or 5.
- **40 cases with 3 repeats find an improvement of 20 points about 9 times in 10**, and one of 10 points only about 1 time in 3.
- **More repeats do not replace more cases.** Ten cases with 12 repeats and 40 cases with 3 repeats cost the same. The 40 cases find more, unless a change helps every case about equally.
- **"Not enough evidence" is not "no difference".** It is the usual answer with ten cases.

## Why repeats are not counted as cases

Three attempts at one case tell us three times about the same material. Ten cases with 12 repeats are ten pieces of evidence and not 120. So the rule first takes the share of good attempts per case, then compares case by case. Cases made from the same source count together as one.

The last column shows the mistake this avoids. Counting every attempt by itself claims a difference that does not exist in up to 27 of 100 comparisons, where the rule here does so in 2 to 7.

## What the simulation assumes

1. Each case has its own difficulty, shared by its repeats. A version passes about 60% of attempts on average, and most cases lie between 20% and 90%.
2. A change works out differently from case to case. How differently is not known for Briefrender, so there are three guesses: `even`, `uneven` and `very uneven`.
3. Given the case and the version, each attempt passes or fails by chance alone. An outage or a changed model halfway through a run breaks this assumption. That is why the attempts of the two versions should alternate.
4. The cases are a fair sample of what customers bring. **No simulation can test this**, and with cases that we made up ourselves it is doubtful.
5. One question is asked per comparison. Whoever looks at eight scores gets eight chances of a false verdict, so name the score that decides before the run.
6. The marks are right. A judge that is often wrong blurs every difference: see [checker-quality.md](checker-quality.md).

The numbers for difficulty and spread are guesses. Replace them once there are real results.

## The tables

"Finds +20" is how often the verdict is "better" when the real improvement is 20 points, for example from 60% to 80%. "False verdict" is how often the verdict is "better" or "worse" although nothing changed on average. Each number comes from 1,000 simulated comparisons, so it can be off by about 3 points. A change must be worth at least 5 points to matter.

### even

A change that adds 10, 20 or 30 points on average makes 4%, 0%, 0% of the cases worse.

| Cases | Repeats | Attempts per version | Finds +10 | Finds +20 | Finds +30 | False verdict | False verdict if attempts are counted one by one |
|---|---|---|---|---|---|---|---|
| 10 | 3 | 30 | 6% | 24% | 57% | 2% | 4% |
| 10 | 12 | 120 | 27% | 85% | 100% | 3% | 4% |
| 20 | 3 | 60 | 20% | 66% | 97% | 4% | 4% |
| 40 | 1 | 40 | 11% | 45% | 87% | 2% | 3% |
| 40 | 3 | 120 | 40% | 95% | 100% | 6% | 5% |

### uneven

A change that adds 10, 20 or 30 points on average makes 27%, 11%, 2% of the cases worse.

| Cases | Repeats | Attempts per version | Finds +10 | Finds +20 | Finds +30 | False verdict | False verdict if attempts are counted one by one |
|---|---|---|---|---|---|---|---|
| 10 | 3 | 30 | 6% | 22% | 54% | 2% | 7% |
| 10 | 12 | 120 | 17% | 62% | 96% | 5% | 17% |
| 20 | 3 | 60 | 18% | 61% | 95% | 5% | 6% |
| 40 | 1 | 40 | 10% | 45% | 87% | 3% | 4% |
| 40 | 3 | 120 | 37% | 91% | 100% | 7% | 8% |

### very uneven

A change that adds 10, 20 or 30 points on average makes 31%, 17%, 6% of the cases worse.

| Cases | Repeats | Attempts per version | Finds +10 | Finds +20 | Finds +30 | False verdict | False verdict if attempts are counted one by one |
|---|---|---|---|---|---|---|---|
| 10 | 3 | 30 | 7% | 22% | 53% | 3% | 9% |
| 10 | 12 | 120 | 13% | 45% | 88% | 5% | 27% |
| 20 | 3 | 60 | 17% | 57% | 94% | 5% | 8% |
| 40 | 1 | 40 | 10% | 44% | 86% | 2% | 4% |
| 40 | 3 | 120 | 33% | 86% | 100% | 6% | 10% |
