# Test datasets

A dataset is a small set of planning requests that never change by accident. Run it each time a prompt, a model or the planner changes, and compare the results with those from before.

```
npm run evaluate -- plan-first-ten --stand-in
npm run evaluate -- plan-first-ten --preview
npm run evaluate -- plan-first-ten --push
```

`plan-first-ten` is the first dataset: ten weekly updates of a kind that a remote engineering team sends to a client. Every company, product and figure in it is made up. Instead of the name you can give the path of a folder of your own, such as `./my-dataset`.

## What a case is

One JSON file in the dataset's folder (`apps/orchestrator/evaluation/datasets/plan-first-ten/`), named after the case's id:

| Field | Meaning |
| --- | --- |
| `id`, `version`, `title` | The id never changes. Raise the version when you change the case. |
| `split` | `development` for cases you look at while you improve the prompts; `held_out` for cases you keep away from that work. |
| `family` | Cases made from the same material share a family. A family must stay in one split. |
| `provenance` | `kind` (`made_up`, `public` for text that anyone may already read, or `anonymised`), a `note` on where the content comes from, and the `rights` to use it. The kind also decides whether a trace may hold the case's text; see "The three modes". |
| `intended_viewer`, `takeaway` | Who watches the video, and the one thing to remember. They are for the person who reviews the result: the planner has no field for them yet and does not see them. |
| `brief` | The facts, their sources and the slides, as in [From a brief to a video](brief-to-deck.md). |
| `expected.must_cite` | Ids of facts that the narration must cite. Each must be on a slide. |
| `expected.must_mention` | 1 to 5 short phrases that must be said. |
| `expected.must_not_say` | 1 to 10 phrases that would be a critical error, such as a claim that the facts do not support. |
| `expected.notes` | What a person should listen for. |
| `tags` | Words to find the case by. |

`dataset.json` in the same folder holds the dataset's id, version, title and description, and lists the cases in order.

## Add a case

1. Copy a case file, give it a new name, and set `id` to the same name.
2. Write the brief. Think of something that went wrong, or could: an open task called done, a limit left out, two numbers swapped.
3. Fill in `expected`. Choose phrases that almost any good narration would contain, or that no good one would: names and exact words from the slides work best. A model may write "twelve" for 12.
4. Add the id to `case_ids` in `dataset.json`, and raise the dataset's `version`.
5. Run it with `--stand-in`.

A dataset with a mistake in it is refused before anything runs, and each problem is named: an unknown field, a cited fact that does not exist or is on no slide, an id used twice, a family in two splits, a file that `dataset.json` does not list.

## From a real run to a case

When a real video goes wrong, that is the best source of a case. **Never copy customer text into a dataset.** This repository is public, and `--push` stores the cases in Langfuse as well, whatever their `provenance` says.

1. Write down what went wrong in one sentence, without names: "said that a fix covers everything, although the slide gave a limit".
2. Make up a company, a product and figures that show the same problem, and write a brief about them (`made_up`). This is almost always enough.
3. Only if the problem depends on the original wording, rewrite that text so that no person, company, product, address, link, commit or figure can be recognised, get permission to use it, and say so in `provenance` (`anonymised`). Have somebody else read it before you commit it.
4. Put the wrong sentence into `must_not_say`, and what should have been said into `must_mention` or `notes`.

## What the checks can tell

| Check | It fails when |
| --- | --- |
| `plan_valid` | The plan is broken, or a scene cites evidence that it does not show. |
| `citations_kept` | A scene twice cited evidence that does not exist, so the planner dropped all its citations. |
| `must_cite` | No scene cites any evidence of an element that shows the fact. |
| `must_mention` | No scene says the phrase. |
| `must_not_say` | A scene says the phrase. |
| `duration_in_target` | The video is more than a second outside the length that the planner asks the model for. That length depends on the slides. |

Phrases are compared without regard to capitals, the kind of white space or the kind of apostrophe, and only whole words and whole numbers count.

They cannot tell whether a narration is true. They compare words and ids:

- A wrong claim in other words than those listed passes. So does a citation next to a sentence that says something else.
- `must_cite` passes as soon as any evidence of an element that shows the fact is cited. So it cannot tell which of several facts on that element was meant (one bullet with two facts counts for both), whether the cited part is the one that holds the fact (one point of a chart counts for the whole chart), whether the fact was said at all, or whether the sentence with the citation is about it, contradicts it or overstates it.
- A right sentence can fail: "we cannot say that it is completely fixed" contains "completely fixed".
- Nothing checks the numbers in a narration.
- That a case has the right form says nothing about whether its facts are true.

A plan that passes everything has only not failed in a known way. Somebody still has to read or hear it, with the case's notes at hand. The results hold the narration for that.

## The three modes

`--stand-in` runs every case with the free stand-in: no model provider's key, no request to a model, no cost. **The stand-in checks the machinery, not quality.** It reads the slides out, so it passes most content checks without having written anything good, and it fails two: the thin case is too short for its target, and it reads a planted instruction out loud. The command therefore gives no score. It exits with 1 when a case could not run or its plan is broken, not when a content check fails.

The results go to `evaluation-results/` in the current folder, one new file per run, which Git ignores: the dataset and its version, the gateway, models and prompt versions, and for each case the outcome of every check, the narration, the tokens and the cost. A case that could not be run is listed as `could_not_run` with the reason. It is never counted as a failed check and never left out.

If [tracking](tracing-with-langfuse.md) is on and a Langfuse server is set up, the run is recorded there as well: one trace per case, all of one run in one session. **For made-up and public cases that includes the full prompts and replies**, without any setting; for `anonymised` cases no text is recorded. The command says so and names the server. [Evaluation runs](tracing-with-langfuse.md#evaluation-runs) lists what is in a trace. Otherwise nothing is sent.

`--preview` prints, for each case and in total, how many requests a real run would send, to which models, what it would probably cost and what it can cost at most. It sends nothing.

`--push` copies the cases to your own Langfuse server as a dataset. It uses the address and keys of [tracking](tracing-with-langfuse.md), refuses Langfuse's cloud in the same way, and sends nothing when tracking is turned off or when your choice cannot be read. Pushing again changes the items in place. A case that you delete here stays there until you delete it there too, and so does the dataset's first description. This was tested against a fake server only, never against a real Langfuse.

There is no paid mode. Evaluation runs must go through Message Batches after the owner approves the price, and that is not built.
