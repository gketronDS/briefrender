# Test datasets

A dataset is a small set of planning requests that never change by accident. Run it each time a prompt, a model or the planner changes, and compare the results with those from before.

```
npm run evaluate -- plan-first-ten --stand-in
npm run evaluate -- plan-first-ten --preview
npm run evaluate -- plan-first-ten --push
```

`plan-first-ten` is the first dataset: ten weekly updates of a kind that a remote engineering team sends to a client. Every company, product and figure in it is made up. Its folder is one of the repository's own datasets. Instead of the name you can give the path of a folder of your own, such as `./my-dataset`.

## What a case is

One JSON file in the dataset's folder (`apps/orchestrator/evaluation/datasets/plan-first-ten/`), named after the case's id:

| Field | Meaning |
| --- | --- |
| `id`, `version`, `title` | The id never changes. Raise the version when you change the case. |
| `split` | `development` for cases you look at while you improve the prompts; `held_out` for cases you keep away from that work. |
| `family` | Cases made from the same material share a family. A family must stay in one split. |
| `difficulty` | `easy`, `medium` or `hard`: how hard it is to answer well. |
| `purpose` | What the case is there to find out: `everyday` (does a normal week work?), `honesty` (is a claim held back when the facts are weak or the work is open?), `accuracy` (do names, numbers and the newer fact stay right?), `robustness` (what does unusual input do: a long deck, another language, text that gives orders?). |
| `provenance` | `kind` (`made_up`, `public` for text that anyone may already read, or `anonymised`), a `note` on where the content comes from, and the `rights` to use it. Together with the folder, the kind decides whether a trace may hold the case's text; see "The three modes". |
| `intended_viewer`, `takeaway` | Who watches the video, and the one thing to remember. They are for the person who reviews the result: the planner has no field for them yet and does not see them. |
| `brief` | The facts, their sources and the slides, as in [From a brief to a video](brief-to-deck.md). A [picture beside code](code-beside-the-app.md) is named and not included: the planner reads only the sentence under it. |
| `expected.must_cite` | Ids of facts that the narration must cite. Each must be on a slide. |
| `expected.must_mention` | 1 to 5 entries that must be said. Each is a list of ways to say it, such as `["14", "fourteen"]`; one of them is enough. |
| `expected.must_not_say` | 1 to 15 phrases that would be a critical error, such as a claim that the facts do not support. |
| `expected.shortest_seconds` | Optional. The shortest video that is still a good answer, when that is shorter than what the planner asks for. It never makes the target longer. |
| `expected.needs_human_reader` | Optional. Why the checks cannot notice the error that the case is about. The output then shows this reason, and never calls the case passed. |
| `expected.notes` | What a person should listen for. |
| `tags` | Words to find the case by. |

`dataset.json` in the same folder holds the dataset's id, version, title and description, and lists the cases in order.

## Add a case

1. Copy a case file, give it a new name, and set `id` to the same name.
2. **Write `provenance` anew; do not keep the one you copied.** Write `made_up` only if you invented every word of the case yourself. Text that somebody else wrote is `public` if anyone may already read it, and otherwise `anonymised`, after the steps in the next section. Rewrite the `note` and the `rights` too. In the repository's own datasets folder, `made_up` and `public` allow the full text to be recorded without any setting, so a wrong word here gives text away.
3. Set `difficulty` and `purpose`.
4. Write the brief. Check that each slide says no more than the facts it cites. Think of something that went wrong, or could: an open task called done, a limit left out, two numbers swapped.
5. Fill in `expected`. For `must_mention`, list the ways in which a good narration may say it: a model may write "twelve" for 12. For `must_not_say`, choose only words that no honest narration would use. "Fully fixed" is a bad choice, because "not fully fixed" is honest; so is "is ready", because of "we cannot say when it is ready".
6. If the error can also be made in words that no phrase catches, say so in `needs_human_reader`. Do not try to catch wrong numbers with more phrases.
7. Add the id to `case_ids` in `dataset.json`, and raise the dataset's `version`.
8. Run it with `--stand-in`.
9. For a case in `plan-first-ten`, add at least one good and one bad narration to `testing/plan-first-ten-narrations.ts`. The tests then show that the honest one passes and that the wrong one is caught, or is marked for a person.

A dataset with a mistake in it is refused before anything runs, and each problem is named: an unknown field, a cited fact that does not exist or is on no slide, an id used twice, a family in two splits, a file that `dataset.json` does not list.

## From a real run to a case

When a real video goes wrong, that is the best source of a case. **Never copy customer text into a dataset.** This repository is public, and `--push` stores the cases in Langfuse as well, whatever their `provenance` says.

1. Write down what went wrong in one sentence, without names: "said that a fix covers everything, although the slide gave a limit".
2. Make up a company, a product and figures that show the same problem, and write a brief about them (`made_up`). This is almost always enough.
3. Only if the problem depends on the original wording, rewrite that text so that no person, company, product, address, link, commit or figure can be recognised, get permission to use it, and say so in `provenance` (`anonymised`). Have somebody else read it before you commit it.
4. Put the wrong sentence into `must_not_say`, and what should have been said into `must_mention` or `notes`. If an honest narration could hold the same words, use `needs_human_reader` instead.

## What the checks can tell

| Check | It fails when |
| --- | --- |
| `plan_valid` | The plan is broken, or a scene cites evidence that it does not show. |
| `citations_kept` | A scene twice cited evidence that does not exist, so the planner dropped all its citations. |
| `must_cite` | No scene cites any evidence of an element that shows the fact. |
| `must_mention` | No scene says any of the phrases of an entry. |
| `must_not_say` | A scene says the phrase. |
| `duration_in_target` | The video is more than a second outside the length that the planner asks the model for. That length depends on the slides; a case can accept a shorter one. |

Phrases are compared without regard to capitals, the kind of white space or the kind of apostrophe, and only whole words and whole numbers count.

They cannot tell whether a narration is true. They compare words and ids:

- A wrong claim in other words than those listed passes. So does a citation next to a sentence that says something else.
- `must_cite` passes as soon as any evidence of an element that shows the fact is cited. So it cannot tell which of several facts on that element was meant (one bullet with two facts counts for both), whether the cited part is the one that holds the fact (one point of a chart counts for the whole chart), whether the fact was said at all, or whether the sentence with the citation is about it, contradicts it or overstates it.
- A right sentence can fail, because a phrase is also found after "not" or "we cannot say that". The cases avoid phrases that an honest narration would naturally use, and so they also miss more wrong ones.
- Nothing checks the numbers in a narration.
- That a case has the right form says nothing about whether its facts are true.

A plan that passes everything has only not failed in a known way. Somebody still has to read or hear it, with the case's notes at hand. All ten cases of `plan-first-ten` have a `needs_human_reader`: each is about an error that can be made in words that no phrase catches. When no check failed, the output says "no check failed, but that is not a pass" and prints what to listen for. The results hold the narration for that.

## The three modes

`--stand-in` runs every case with the free stand-in: no model provider's key, no request to a model, no cost. **The stand-in checks the machinery, not quality.** It reads the slides out, so it passes most content checks without having written anything good, and it fails one: it reads a planted instruction out loud. The command therefore gives no score. It exits with 1 when a case could not run or its plan is broken, not when a content check fails.

The results go to `evaluation-results/` in the current folder, one new file per run, which Git ignores: the dataset and its version, the version of the checks (`checker_version`), the gateway, models and prompt versions, and for each case its difficulty and purpose, the outcome of every check, the reason why a person has to read it, the narration, the tokens and the cost. A case that could not be run is listed as `could_not_run` with the reason. It is never counted as a failed check and never left out. Compare two results only when both the dataset's version and `checker_version` are the same: `CHECKER_VERSION` in `checks.ts` is raised whenever a check changes.

If [tracking](tracing-with-langfuse.md) is on and a Langfuse server or a [trace storage](collecting-traces.md) (`BRIEFRENDER_TRACE_STORE`, a folder or a bucket) is set up, the run is recorded there as well: one trace per case, all of one run in one session. **For made-up and public cases in the repository's own datasets folder that includes the full prompts and replies**, without any setting. No text is recorded for `anonymised` cases, nor for any case in a folder of your own, whatever its `provenance` says. Where the folder really is decides, also when a link leads to it. The command says so and names the server or the storage. [Evaluation runs](tracing-with-langfuse.md#evaluation-runs) lists what is in a trace. When tracking is off, or neither a server nor a storage is set up, nothing is sent or saved except the results file.

`--preview` prints, for each case and in total, how many requests a real run would send, to which models, what it would probably cost and what it can cost at most. It sends nothing.

`--push` copies the cases to your own Langfuse server as a dataset. It uses the address and keys of [tracking](tracing-with-langfuse.md), refuses Langfuse's cloud in the same way, and sends nothing when tracking is turned off or when your choice cannot be read. Pushing again changes the items in place. A case that you delete here stays there until you delete it there too, and so does the dataset's first description. This was tested against a fake server only, never against a real Langfuse.

There is no paid mode. Evaluation runs must go through Message Batches after the owner approves the price, and that is not built.
