# The fact check

```bash
npm run cli -- check <folder> [--strict]
```

`check` reads `deck.json` and `plan.json` in the folder, compares the narration with the evidence, and writes the result into `plan.json` under `fact_check`. No model is asked and nothing is sent over the network.

The evidence is the text that the plan step took from the deck: table cells, chart labels and values, and sentences. `plan.json` carries a copy of it for the elements it features, and that copy is what the check reads.

Every other key and value in `plan.json` is kept, also keys this version does not know, and `revision` stays the same. The file is written anew, not edited in place, so its text can differ:

- Spacing and line breaks are laid out again.
- A number can be spelled another way: `5.0` becomes `5` and `1E2` becomes `100`. A decimal keeps about 17 digits. A whole number too large to be kept exactly is refused, and the file is left as it was.
- Keys that are whole numbers move to the front of their object. Of a key that appears twice, only the last value is kept.
- Bytes that are not valid UTF-8 become the replacement character `\ufffd`.

## What it checks

**1. Does the narration state the facts it shows?** Each table cell, chart axis and labelled number of a featured element becomes a question, for example `What is Revenue/Q3?` with the answer `1,200`. The first scene that features the element should state the answer.

- The same text counts, whatever its case and punctuation.
- Otherwise the same numbers count, within 1%. `1,200`, `1200`, `$1.2k` and `1,195` all state `1,200`.

At least 70% of the questions must be answered.

**2. Does narration without evidence make claims?** When a scene cites no evidence that exists in the plan, each of its sentences of three words or more is a claim. A claim is supported when it contains a piece of evidence, is contained in one, or shares at least 70% of its different words with one. Any evidence in the plan counts, not only the scene's own.

The check passes when there is no unsupported claim and enough questions are answered.

## Reading the output

```
Scene   Claims checked      Unsupported  Facts stated
scn_01  2                   0            1 of 1
scn_02  1                   1            0 of 0
scn_03  0 (cites evidence)  0            0 of 0

Unsupported claims: 1, each compared with all 2 pieces of evidence in the plan
  scn_02: "Our churn moon is cheese."
    closest: e:1 "Churn fell below two percent" (1 of 5 words)

Facts stated by the narration: 1 of 1 (100%; 70% needed)
Fact check: not passed
```

The exit code is 0 when the check passed, 1 when it did not or when a file was refused, and 2 for a wrong command line. `--strict` makes any unsupported claim exit 1. Today that is already so without it, because a plan with an unsupported claim never passes.

`fact_check.questions` in `plan.json` lists every question, with `correct: false` for each fact the narration does not state.

## What it cannot do

**It cannot tell whether the deck is true, or still current.** It compares the narration with the deck's own text and nothing else. If a slide says "We have 40 offices" and ten closed last year, the narration "We have 40 offices" passes.

**It does not check the sentences of a scene that cites evidence.** One evidence reference that exists is enough for the whole scene. A scene that cites the cell `1,200` and says "Revenue was 9,000, the best in the industry" has no unsupported claim. The wrong number shows up only as an unanswered question, and the check can still pass if 70% of the questions are answered.

**It compares words, not meaning.**

- "Churn never fell below two percent" shares five of its six words with the evidence "Churn fell below two percent", so it counts as supported although it says the opposite.
- "Fewer customers left" is not recognised as the evidence "Churn fell".
- A number written as a word is not read: "twelve" does not state `12`.
- Units, currencies and minus signs are ignored: "45 ships" states `45%`, "£40" states `€40`, and "a gain of 12" states `-12`.
- Very short evidence supports almost anything. A cell that holds only `a` is contained in most sentences.

**A sentence with a rounded number needs a citation.** With no evidence cited, "Revenue reached 1.2k" is an unsupported claim even when the evidence is `1,200`: the 1% rule is for questions, and claims are compared as words.

**A plan that does not pass is not always wrong.** The check expects the narration to state 70% of every featured table and chart. Good narration of a large table names two or three cells, so it does not pass. The first series of a chart gets no questions, and later ones are named by their position ("What was 1?"), because that is how the evidence records them.

**It trusts the copy of the evidence in `plan.json`.** Someone who edits that file can edit the evidence too.

## Limits

`check` refuses a file over 32 MB, more than 60 scenes, a narration over 10,000 characters, more than 20,000 pieces or 2,000,000 characters of evidence, and combinations that would take more than a few seconds to compare. A refused plan is left as it was.
