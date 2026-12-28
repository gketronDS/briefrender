# Changing a prompt

The plan step asks the model four things, and the story step three. Each prompt has an id, a version and its words, together in one file. The files of `plan` are in `apps/orchestrator/director/`, and that of `story` is in `apps/orchestrator/story/`:

| Prompt | File | Asks for |
|---|---|---|
| `annotate.chart_oneliner` | `annotate-chart.ts` | one sentence about a chart |
| `annotate.table_summary` | `annotate.ts` | one sentence about a table |
| `plan.outline` | `outline.ts` | the story of the video and its scenes, and more words when the brief names a viewer |
| `plan.narration` | `narrate.ts` | the words of one scene, more words when the brief names a viewer, and a retry text for when it cites evidence that does not exist |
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

4. Add that line at the end of `released-prompts.ts`. Never change or remove an old line; [a check](#the-record-cannot-change-unnoticed) refuses it.
5. Run `npm run typecheck` and `npm run test:pipeline`. A change of words alone fails no other test.

### Fields

A `{field}` in a template is where the code puts the deck's text, the evidence or a number. Keep each field exactly once. The tests compare what the code puts there with recordings of the older Python pipeline, whatever the words around it say. A new or removed field needs a change to the code and to those tests, so make it a pull request of its own.

- **Tags** such as `<evidence>` mark the deck's text as data. Keep them and the line breaks next to them. A new tag must also go in `PROMPT_TAG_NAMES` in `prompt-safety.ts`; a test says so if you forget.
- **`{word_budget}`** needs a line with no other field on it, because the free stand-in reads the number from that line.
- A few words are not in the templates, such as `(no evidence spans — narrate transitions only)`. The code writes them. They have no version, and changing them does fail the recorded tests.

### The record cannot change unnoticed

On every pull request to main, the workflow `released-prompts.yml` compares `released-prompts.ts` with main's. Only new lines at the end of the list pass: a changed, moved or removed line fails, and so does any other change to the file, comments included. To run it yourself:

```bash
git fetch origin main && node infra/released-prompts/main.ts
```

GitHub runs main's copy of the check, so changing the check in the same pull request does not help. It has these limits:

- A pull request can still change the workflow file itself, or remove the check so that later ones fail. Look closely at any pull request that touches `.github/workflows/released-prompts.yml` or `infra/released-prompts/`.
- GitHub skips the check, without a warning, when the last commit's message contains a text such as `[skip ci]`.
- A red check does not stop a merge, and a push straight to main is not checked. The repository owner can close both gaps, and the skipped check, in GitHub's branch settings by requiring this check on main.
- It protects old lines. That today's words match their line is checked by `prompt-record.test.ts`, which a pull request can change like any other test.

### Text from a source

A deck, a table or a model's earlier reply can hold text written to look like part of the prompt. `hostile-prompts.test.ts` runs the whole planner with such text in every place it can go, and checks that the prompt keeps its structure and that our instructions stay the same.

- A new field that takes source text must pass through `sanitizeForPrompt` and then `neutralizePromptTags`. The tests fail when a deck text reaches a prompt from a place they do not list; add it to `DECK_TEXTS_IN_PROMPTS`.
- If the field reads a part of the deck that `testing/planted-deck.ts` does not have yet, add that part there first. The tests cannot notice it otherwise.
- To see that a test protects a guard, remove the guard, watch the test fail, and put it back.

`neutralizePromptTags` also catches a tag in capitals, a closing tag with spaces in it, and invisible characters in front of the name. It leaves an opening tag with a space, such as `< unit>`, because `tokens < context` is an ordinary comparison, and it does not know look-alike letters.

These tests show what a model is sent. Whether it obeys an order that it reads inside the data can only be seen in a paid run.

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

Put the old words and the old version back, for example with `git revert`. If you revert the whole change, its line leaves `released-prompts.ts` as well: put that line back, so its number is not used again for other words. The check on GitHub refuses the pull request until you do. The old line is still in the record, so nothing else is needed. In a folder that still has its old replies, the same deck and settings are answered from the cache at no cost.

`plan.json` names the prompt version only for chart and table summaries (`summary_prompt`). It does not say which outline or narration version wrote it, so note that yourself when you compare.
