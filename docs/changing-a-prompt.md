# Changing a prompt

The plan step asks the model four things, and the story step three. Each prompt has an id, a version and its words, together in one file. The files of `plan` are in `apps/orchestrator/director/`, and that of `story` is in `apps/orchestrator/story/`:

| Prompt | File | Asks for |
|---|---|---|
| `annotate.chart_oneliner` | `annotate-chart.ts` | one sentence about a chart |
| `annotate.table_summary` | `annotate.ts` | one sentence about a table |
| `plan.outline` | `outline.ts` | the story of the video and its scenes |
| `plan.narration` | `narrate.ts` | the words of one scene, and a retry text for when it cites evidence that does not exist |
| `story.select` | `story-prompts.ts` | the passages of a long source that matter |
| `story.propose` | `story-prompts.ts` | the title and points of a story, and a retry text that lists the problems |
| `story.check` | `story-prompts.ts` | whether the quotes support each claim |

`apps/orchestrator/director/released-prompts.ts` records every version with a SHA-256 of its words. A test fails when the words and the version do not match that record.

## Steps

1. Change the words in the prompt's `…_TEMPLATE`. Update the comment above it if it says the words are copied from the reference.
2. Give it a new version in the `…_PROMPT_VERSION` line above it. The retry text shares the narration prompt's version.
3. Run the check. It fails and prints the line to add:

   ```bash
   node --test apps/orchestrator/director/testing/prompt-record.test.ts
   ```

4. Add that line at the end of `released-prompts.ts`. Never change or remove an old line.
5. Run `npm run typecheck` and `npm run test:pipeline`. A change of words alone fails no other test.

### Fields

A `{field}` in a template is where the code puts the deck's text, the evidence or a number. Keep each field exactly once. The tests compare what the code puts there with recordings of the older Python pipeline, whatever the words around it say. A new or removed field needs a change to the code and to those tests, so make it a pull request of its own.

- **Tags** such as `<evidence>` mark the deck's text as data. Keep them and the line breaks next to them. A new tag must also go in `PROMPT_TAG_NAMES` in `prompt-safety.ts`; a test says so if you forget.
- **`{word_budget}`** needs a line with no other field on it, because the free stand-in reads the number from that line.
- A few words are not in the templates, such as `(no evidence spans — narrate transitions only)`. The code writes them. They have no version, and changing them does fail the recorded tests.

## Compare with the previous version

**Free.** None of these asks a model:

- `git diff main -- apps/orchestrator` shows the change in the words.
- `npm run cli -- plan <folder> --preview` shows what a run would cost now (`story` has a `--preview` too). Run it before and after the change. Its digest changes with the words, so an approval given for the old words does not cover the new ones.

The free stand-in (`--stand-in`) does not follow the prompt's instructions, so its plan tells you nothing about the new words.

**Paid.** Only a real run shows whether the new words are better, and it costs money. Show the owner the preview's price first, and wait for their approval. No command compares two versions for you yet. By hand:

1. Copy the job folder, so that the new `plan.json` does not replace the old one.
2. Preview the copy, get the price approved, then run it with `--confirm-cost <digest>`.
3. Read the two `plan.json` files side by side, and run `npm run cli -- check <folder>` on both. The check is free, but it does not prove that a narration is correct ([what it can find](fact-check.md)).

One deck is weak evidence: the same prompt can also give a different reply the next time. A larger comparison is an evaluation run, and `AGENTS.md` says how those are approved and sent.

**The reply cache.** Replies are saved in the folder's `model-replies/` under a hash of the whole request, prompt text included. New words are therefore never answered with an old reply. Requests that did not change are answered from the cache at no cost. A change early on can change later requests too: the narration prompts contain the outline, and the outline prompt can contain a table's summary with its prompt version.

## Go back

Put the old words and the old version back, for example with `git revert`. If you revert the whole change, its line leaves `released-prompts.ts` as well: put that line back if any plan was made with that version, so its number is not used again for other words. The old line is still in the record, so nothing else is needed. In a folder that still has its old replies, the same deck and settings are answered from the cache at no cost.

`plan.json` names the prompt version only for chart and table summaries (`summary_prompt`). It does not say which outline or narration version wrote it, so note that yourself when you compare.
