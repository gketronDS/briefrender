# The fact check

This is a word-matching check ported from the older pipeline. It does not compare the sentences of a scene that cites evidence. So on a plan whose scenes all cite evidence, and show no table or chart it can ask about, it compares nothing, says so and exits with 1; that is expected until the number audit is added.

```bash
npm run cli -- check <folder> [--strict]
```

`check` reads `deck.json` and `plan.json` in the folder, compares the narration with the evidence, and writes the result into `plan.json` under `fact_check`. No model is asked and no text is sent over the network. If the plan run was recorded and tracking is set up when you check, `check` adds its counts on your own tracking server or in your trace storage, which can be a bucket; see [Tracking of plan runs](tracing-with-langfuse.md#what-the-check-matched-and-how-much-was-changed).

**What a pass means:** in the scenes that were compared, every sentence that was audited repeats words of the deck, and at least 70% of the facts of the featured tables and charts appear somewhere in the narration. **It does not mean that the narration is correct.** In a review of 23 wrong narrations, comparing them caught 3, lowered a count for 2, and left no trace of the other 18. The command fails 9 of the 23: those 3, and 6 where it had nothing to compare. The other 14 exit with code 0.

The evidence is the text that the plan step took from the deck: table cells, chart labels and values, and sentences. `plan.json` carries a copy of it for the elements it features, and that copy is what the check reads.

Every other key and value in `plan.json` is kept, also keys this version does not know, and `revision` stays the same. The file is written anew, not edited in place, so its text can differ:

- Spacing and line breaks are laid out again.
- A number can be spelled another way: `5.0` becomes `5` and `1E2` becomes `100`. A decimal keeps about 17 digits. A whole number past 9,007,199,254,740,991 is refused, and the file is left as it was: some of those cannot be held exactly, and the command cannot tell which ones were rounded.
- Keys that are whole numbers move to the front of their object. Of a key that appears twice, only the last value is kept.
- If `plan.json` is a symbolic link, the link is replaced by a regular file. The file it pointed to keeps the old plan.
- Bytes that are not valid UTF-8 become the replacement character `\ufffd`.

If another program saves `plan.json` while `check` runs, that save is kept: the result is not written, the command says so and exits with 1. Run it again.

## What it checks

**1. Does the narration state the facts it shows?** Each table cell, chart axis and labelled number of a featured element becomes a question, for example `What is Revenue/Q3?` with the answer `1,200`. The first scene that features the element should state the answer.

- The same text counts, whatever its case and punctuation.
- Otherwise the same numbers count, within 1%. `1,200`, `1200`, `$1.2k` and `1,195` all state `1,200`.

At least 70% of the questions must be answered.

**2. Does narration without evidence make claims?** When a scene cites no evidence that exists in the plan, each of its sentences of three words or more is a claim. A claim is supported when it contains a piece of evidence, is contained in one, or shares at least 70% of its different words with one. Any evidence in the plan counts, not only the scene's own.

**3. Is the evidence the deck's?** The copy in `plan.json` must be what the plan step takes from `deck.json`: the same text, table, chart values and content hash for each element, and the same evidence. Evidence on an element that the plan step takes none from, such as a picture in an uploaded deck, counts as a difference too. So does an element that a scene features and `plan.json` holds no copy of. If any element differs, the check does not pass.

The check passes when there is no unsupported claim, enough questions are answered, the evidence is the deck's, and at least one thing was compared.

## Reading the output

`Only code cited: …` names the scenes whose narration cites nothing but code from a brief. It does not change the result or the exit code. Code does not show what the app did, so read those scenes yourself.

```
Scene   Claims checked      Unsupported  Facts stated
scn_01  0 (cites evidence)  0            3 of 4
scn_02  1                   1            0 of 0
scn_03  0 (cites evidence)  0            0 of 0

Unsupported claims: 1, each compared with all 5 pieces of evidence in the plan
  scn_02: "Our churn moon is cheese."
    closest: n:text:0 "Churn fell below two percent" (1 of 5 words)

Facts not stated: 1
  scn_01: "What is EMEA/Sales?" expects "120"

Facts stated by the narration: 3 of 4 (75%; 70% needed)
Fact check: not passed
Not compared: 1 of 3 scenes (scn_03). A wrong number there is not detected by this check.
Sentences not audited: 1 scene that cites evidence (scn_01). A wrong number there shows only if it leaves a fact unstated.
```

When the check passes, the result line reads:

```
Fact check: no unsupported claim found by word matching. This check does not verify numbers, labels or years.
```

It never says only "passed". Read the lines after it too: they name the scenes that were not compared. The first twenty unstated facts are always listed, because one of them can be the only trace of a wrong number.

The exit code is 0 when the check passed, 1 when it did not or when a file was refused, and 2 for a wrong command line. `--strict` makes any unsupported claim exit 1. Today that is already so without it, because a plan with an unsupported claim never passes.

In `plan.json`, `fact_check.summary` says what was compared, and its `failures` list is empty only when the command succeeded: `not_passed`, `nothing_compared` or `evidence_differs`. Read that list rather than `fact_check.passed`, which covers rules 1 and 2 only and is true when nothing was compared. `fact_check.questions` lists every question.

## What it cannot do

**It cannot tell whether the deck is true, or still current.** It compares the narration with the deck's own text and nothing else. If a slide says "We have 40 offices" and ten closed last year, the narration "We have 40 offices" passes.

**It does not check the sentences of a scene that cites evidence.** One evidence reference that exists is enough for the whole scene. What is left are the questions about its tables and charts:

- A scene that shows only text has no questions, so nothing in it is compared. "Revenue grew 21%" is not detected when the slide says 12%. The command lists such scenes as not compared.
- In a scene with a table or chart, a wrong number can leave a fact unstated. The check still passes if 70% of the facts are stated.

**It does not check the first series of a chart.** The evidence numbers the series from 0, and a series numbered 0 counts as having no name, so its values get no questions. In a chart with one series, every value in the narration can be wrong while all the facts asked about, which are the names along the axis, are stated: the output says 100%. Later series are asked about by their number ("What was 1?").

**It does not tie a number to its label.** The number only has to appear somewhere in the narration.

- Swapped labels pass: "APAC 120 and EMEA 340" states every cell of a table that says the opposite.
- Digits inside a longer number count: 1200 is accepted for `120`, and 3405 for `340`.
- Units, currencies and minus signs are ignored: "45 ships" states `45%`, "£40" states `€40`, and "a gain of 12" states `-12`.
- A number written as a word is not read: "twelve" does not state `12`.

**It compares words, not meaning.** A sentence without a citation is supported when enough of its words match, so one wrong word or number among them passes:

- A wrong year: "Revenue grew 12% in 2019 to $4.2M" for a slide that says 2023.
- A wrong size: "$4.2B" for `$4.2M`.
- A reversed meaning: "Churn never fell below two percent" for "Churn fell below two percent".
- A share told as growth: "Mobile orders grew 45%" for "Mobile holds a 45% share of orders".
- A short label: any sentence that contains a piece of evidence is supported, even if that is only `Q1` or `a`. "Q1 was the best quarter in company history" passes when a chart has a `Q1`.

In the other direction, "Fewer customers left" is not recognised as the evidence "Churn fell".

**It never checks a sentence of one or two words.** "Revenue tripled." is not a claim.

**A sentence with a rounded number needs a citation.** With no evidence cited, "Revenue reached 1.2k" is an unsupported claim even when the evidence is `1,200`: the 1% rule is for questions, and claims are compared as words.

**A plan that does not pass is not always wrong.** The check expects the narration to state 70% of every featured table and chart. Good narration of a large table names two or three cells, so it does not pass.

**Empty table cells count against the narration.** An empty cell, or one that holds only a dash, asks a question that nothing can answer. When more than 30% of all the questions are of this kind, the plan can never pass. The output counts them on a line of their own.

## Limits

`check` refuses a file over 8 MB or with more than 300,000 values, more than 60 scenes, a narration over 10,000 characters, more than 20,000 pieces or 2,000,000 characters of evidence, one piece of evidence over 100,000 characters, a table header over 10,000 characters, featured elements whose text, tables and charts in `deck.json` make more than 20,000 pieces of evidence, and combinations that would take too long to compare: ordinary text takes 2 seconds at most, and text made to be slow about 12. It also refuses when the plan with the result in it would be over one of the first two limits, because no later `check` could read that file. A refused plan is left as it was.
