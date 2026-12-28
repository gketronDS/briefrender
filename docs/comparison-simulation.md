# How far a comparison can be trusted

Two versions of Briefrender never give exactly the same results, even when nothing changed. So a comparison needs a rule for what may be luck. The rule is in `apps/orchestrator/experiments/compare.ts`, and this page shows what it can and cannot find.

```bash
npm run simulate-comparison            # all the tables below; free, about 8 minutes
npm run simulate-comparison -- uneven  # one of them, about 2 minutes
```

The command makes up versions whose real difference is known, compares them with the real rule, and counts how often the verdict is right. The seed is fixed, so you get the same tables.

## What to remember

- **Ten cases show only very large differences.** With 3 repeats each, a real improvement of 20 points is found about 1 time in 5.
- **40 cases with 3 repeats find an improvement of 20 points in 77% to 93% of comparisons**, and one of 10 points in only 26% to 35%.
- **More repeats do not replace more cases.** Ten cases with 12 repeats and 40 cases with 3 repeats take the same number of attempts, and the 40 cases find more in every table.
- **"Not enough evidence" is not "no difference", and it does not mean "no harm done".** When nothing changed, it is the answer about 95% of the time, also with 40 cases. "About the same" practically never comes out at these sizes: it would take far more cases to show it.
- **"Better" means surely better than nothing.** The gain can still be smaller than the 5 points that we said matter, so read the range next to the verdict.

## Why repeats are not counted as cases

Three attempts at one case tell us three times about the same material. Ten cases with 12 repeats are ten pieces of evidence and not 120. So the rule first takes the share of good attempts per case, then compares case by case. Cases made from the same source count together as one.

The last column shows the usual shortcut: a textbook range that counts every attempt by itself, and ignores that both versions had the same cases. It claims a difference that does not exist in up to 28 of 100 comparisons. The rule here does so in 2 to 5.

## What the simulation assumes

1. Each case has its own difficulty, shared by its repeats. A version passes about 60% of attempts on average, and most cases lie between 20% and 90%.
2. A change works out differently from case to case. How differently is not known for Briefrender, so there are four guesses. In three of them the effects follow a bell curve that is narrow, wide or very wide; in the fourth the change breaks one case in ten.
3. Luck pushes a case up as easily as down. The rule itself needs this. It is least true when a change helps most cases a little and ruins a few: ten cases hold none of the ruined ones in 35 of 100 draws, and then no rule can see the damage. So look at the worst cases as well as the verdict, and let a new critical error block a version whatever its average.
4. Given the case and the version, each attempt passes or fails by chance alone. An outage or a changed model halfway through a run breaks this. That is why the attempts of the two versions should alternate.
5. The cases are a fair sample of what customers bring. **No simulation can test this**, and with cases that we made up ourselves it is doubtful.
6. One question is asked per comparison. Whoever looks at eight scores gets eight chances of a false verdict, so name the score that decides before the run.
7. The marks are right. A judge that is often wrong blurs every difference: see [checker-quality.md](checker-quality.md).

The numbers for difficulty and spread are guesses. Replace them once there are real results.

## The tables

"Finds +20" is how often the verdict is "better" when the real improvement is 20 points, for example from 60% to 80%. The columns after it show the verdicts when nothing changed on average. Each number comes from 2,000 simulated comparisons, so it can be off by about 2 points.

### even

A change that adds 10 or 20 points on average makes 3% or 0% of the cases worse.

| Cases | Repeats | Attempts per version | Finds +10 | Finds +20 | False "better" | False "worse" | "About the same" | False verdicts if attempts are counted one by one |
|---|---|---|---|---|---|---|---|---|
| 10 | 3 | 30 | 5% | 21% | 1% | 1% | 0% | 4% |
| 10 | 12 | 120 | 26% | 82% | 2% | 2% | 0% | 5% |
| 20 | 3 | 60 | 16% | 61% | 2% | 1% | 0% | 4% |
| 40 | 1 | 40 | 12% | 43% | 2% | 1% | 0% | 4% |
| 40 | 3 | 120 | 35% | 93% | 2% | 2% | 0% | 4% |

### uneven

A change that adds 10 or 20 points on average makes 28% or 11% of the cases worse.

| Cases | Repeats | Attempts per version | Finds +10 | Finds +20 | False "better" | False "worse" | "About the same" | False verdicts if attempts are counted one by one |
|---|---|---|---|---|---|---|---|---|
| 10 | 3 | 30 | 6% | 21% | 1% | 1% | 0% | 6% |
| 10 | 12 | 120 | 17% | 59% | 2% | 2% | 0% | 18% |
| 20 | 3 | 60 | 14% | 54% | 1% | 1% | 0% | 5% |
| 40 | 1 | 40 | 11% | 42% | 1% | 1% | 0% | 3% |
| 40 | 3 | 120 | 30% | 87% | 2% | 2% | 0% | 7% |

### very uneven

A change that adds 10 or 20 points on average makes 31% or 17% of the cases worse.

| Cases | Repeats | Attempts per version | Finds +10 | Finds +20 | False "better" | False "worse" | "About the same" | False verdicts if attempts are counted one by one |
|---|---|---|---|---|---|---|---|---|
| 10 | 3 | 30 | 5% | 19% | 1% | 1% | 0% | 8% |
| 10 | 12 | 120 | 14% | 44% | 2% | 2% | 0% | 28% |
| 20 | 3 | 60 | 13% | 48% | 1% | 1% | 0% | 8% |
| 40 | 1 | 40 | 10% | 41% | 1% | 1% | 0% | 4% |
| 40 | 3 | 120 | 26% | 83% | 3% | 2% | 0% | 9% |

### rare breakage

A change that adds 10 or 20 points on average makes 10% or 10% of the cases worse.

| Cases | Repeats | Attempts per version | Finds +10 | Finds +20 | False "better" | False "worse" | "About the same" | False verdicts if attempts are counted one by one |
|---|---|---|---|---|---|---|---|---|
| 10 | 3 | 30 | 7% | 22% | 1% | 1% | 0% | 6% |
| 10 | 12 | 120 | 27% | 45% | 4% | 1% | 0% | 17% |
| 20 | 3 | 60 | 15% | 45% | 2% | 1% | 0% | 6% |
| 40 | 1 | 40 | 10% | 41% | 1% | 1% | 0% | 3% |
| 40 | 3 | 120 | 29% | 77% | 2% | 2% | 0% | 7% |
