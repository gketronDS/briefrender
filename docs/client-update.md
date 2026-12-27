# A client update from a repository

Five commands turn a repository's recent pull requests into the slides and the script of a video for a client. Only `plan` with a confirmed cost uses a paid model.

```
npm run cli -- collect github <owner>/<repo> --out <folder> --since <date>
npm run cli -- draft <folder>
npm run cli -- brief <folder>/brief.json --out <folder>
npm run cli -- facts <folder>
npm run cli -- plan <folder> --preview
```

| Command | Reads | Writes |
| --- | --- | --- |
| [`collect`](collecting-from-github.md) | GitHub | `repository-evidence.json`: the state of each pull request and its checks |
| `draft` | `repository-evidence.json` | `brief.json`: facts with their sources, and the slides that cite them |
| [`brief`](brief-to-deck.md) | `brief.json` | `deck.json`: the slides, ready for `plan` and `render` |
| [`facts`](facts-against-the-record.md) | `deck.json` and `repository-evidence.json` | `facts-check.json`: whether the record still agrees |

**Read `brief.json` between `draft` and `brief`.** Its words come from pull request titles, which developers wrote for each other. Change what a client would not understand, and leave the `source` of each fact alone, so that `facts` can still check it.

## What the draft says

The slides always come in this order, and one with nothing to say is left out:

1. **Title.** The repository's name, and what the record covers, such as "Changes from 21 to 24 December 2026".
2. **What changed.** Up to 9 changes that were merged and reached the default branch, three to a slide.
3. **Merged, then taken back.** Up to 3 changes that a later commit reverted. They are not among the changes above, and the totals count them apart.
4. **Not merged yet.** Up to 3 open changes.
5. **Not known to be in main.** Up to 3 changes that were merged into another branch. The slide names the repository's own default branch, or says "the default branch" when the name is over 30 characters or too wide.
6. **What the automatic checks said** about all the changes in the default branch, without the reverted ones. Those with a problem are named by number.
7. **What this update covers.** The totals. When the slides do not show every change, the line says how many they do show.

People's changes come before those of a bot account, so that a weekly update of dependencies does not fill the slides, and then the newest come first. No slide shows who wrote a change or how large it was: neither says what it is worth.

The slides say "merged", never "released" or "live". The record may name the GitHub release that holds a change, but that does not show what customers have. The states behind the words are in [what each state means](collecting-from-github.md#what-each-state-means).

A title is used as its author wrote it, with small changes only:

- A prefix for developers, such as `feat(cli):`, is removed. `fix:`, `perf:`, `test:` and `revert:` stay as a word, because the title after them often names the problem: "Fix: customers are charged twice".
- Backticks are removed, and so are emoji at the start or the end.
- A long title is cut at a word and ends in "…".
- A title with anything else that the slides cannot draw, such as Japanese or an emoji in the middle, becomes "A change whose title cannot be shown here", because half a title could say something else.

The command also prints a line to look at when a merged pull request's title starts with "Revert", and when a title or label mentions security. These are only words it looks for, so it misses some, and it leaves nothing out of the brief because of them.

The same record always gives the same brief. A pull request's fact is always called `f_pr_<number>`, and each total keeps its name too (`f_count_merged`, `f_checks_failing` and so on), so two drafts can be compared.

## When it refuses

It writes nothing, says why in one sentence and exits with 1 when:

- the record is missing, or is not one that `collect` wrote;
- GitHub's request limit stopped the collection, so that the totals would be wrong;
- the record lists no pull request;
- the folder already holds a `brief.json` that is different from the draft. You may have changed it, so move it or add `--replace`.

The exit code is 0 when the brief was written, and 2 for bad usage.

## What it cannot know

- **Whether a title is true.** The record proves that a change was merged and what its checks said, not that the change does what its title says.
- **Whether a fix is announced as a bug.** A title without `fix:`, such as "Customers are charged twice", reads as if the bug were the news. Reword it.
- **Whether a change is still there.** A revert is found only by its commit message. A change undone in another way still counts as merged, and so does one whose record says `unknown`, because only a part was undone or it may have been put back. `collect` prints the numbers of those: look at them.
- **Which changes matter to the client.** It takes the newest. Use `--pulls` with `collect` to choose them yourself.
- **What a change means for the client.** No model has read the code or rewritten the titles.
- **Whether a title may be shown.** A private repository's titles can hold names or details that a client should not see.
- **Changes made without a pull request.** `collect` does not list them.

## Where the code is

- `apps/orchestrator/sources/github/draft-brief.ts` makes the brief. `draftBrief` takes the evidence and returns a brief; it opens no file.
- `apps/orchestrator/sources/github/draft-title.ts` turns a title into a point.
- `apps/orchestrator/sources/github/draft-warnings.ts` finds the reverts and the words about security.
- `apps/cli/src/draft-command.ts` reads, refuses, writes and prints.
