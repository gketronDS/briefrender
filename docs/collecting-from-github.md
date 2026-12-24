# Collecting what a GitHub repository delivered

A pull request's own description says what its author meant to do. It does not say whether the change was merged, or whether its checks passed. This command writes down that state, so that a later step can check a video's claims against it.

```
npm run cli -- collect github <owner>/<repo> --out <folder> [--since <date>] [--until <date>] [--pulls <n,n,...>] [--sizes]
```

For example:

```
npm run cli -- collect github example-org/example-repo --out path/to/job --since 2026-03-01 --until 2026-03-31
```

It writes `repository-evidence.json` into the folder (creating the folder if needed, and replacing an earlier file) and prints how many pull requests were merged, open and closed without merging, how the checks of the merged ones ended, and how many requests it made. It only reads from GitHub.

## Which pull requests

- `--since` and `--until` are days in UTC, and both are inside the window. Either can be left out. A merged pull request is placed by the time it was merged, one closed without merging by the time it was closed, and an open one by its latest update.
- With no dates, it takes the 30 most recently updated pull requests. The file does not record that it was cut at 30; the command prints a line that says so.
- `--pulls 12,15` reads exactly those numbers instead. It cannot be combined with dates.
- `--sizes` adds the changed files and the added and deleted lines. Pull requests named with `--pulls` always have them.

## What it reads

For each pull request: the number, title, state, draft flag, times, target branch, commits, author's login, labels, and the checks. It does not read or store the description, the comments or the code.

Checks are GitHub's check runs and the older commit statuses together. For a merged pull request they are read at the merge commit. If there are none there, they are read at the last commit of the pull request's own branch, and the file records which of the two it was (`commit_kind`). For any other pull request they are read at that last commit.

| `checks.summary` | Meaning |
| --- | --- |
| `failed` | at least one check failed, ended in an error, timed out, was cancelled or needs someone to act |
| `pending` | none failed, but at least one has not finished, or ended in a way this command does not know |
| `passed` | at least one succeeded, and the rest succeeded, were skipped, were neutral or were stale |
| `none` | there are no checks, or all were skipped, neutral or stale |

## What each state means

`assessDelivery` (in `apps/orchestrator/sources/github/assess-delivery.ts`) turns a recorded pull request into one of these, with a sentence a client could read. The days in the sentences are UTC days.

| State | Meaning |
| --- | --- |
| `delivered_and_checked` | merged, and its checks passed |
| `delivered_checks_failing` | merged, although a check did not pass |
| `delivered_checks_pending` | merged, and a check had no result yet when this was collected |
| `delivered_unchecked` | merged, and no check gave a verdict |
| `in_progress` | still open, so nothing in it is true of the product yet |
| `dropped` | closed without being merged |

## What it cannot know

- A change that was merged and later reverted still shows as delivered.
- Checks that ran only on the pull request's own last commit say nothing certain about the merged result.
- Commits pushed without a pull request are not listed.
- "Passed" means that the checks GitHub knows about passed, not that the software works.
- "Merged" means merged into the pull request's target branch. If `base_branch` is not the repository's `default_branch`, the change may not have reached the main line.
- The file describes the moment in `collected_at`. A pull request that changes while the command is reading the list can be missed; run it again if the repository is busy.

## Giving it a token

A public repository can be read without a token. A private one needs a token that may read the repository's contents, pull requests, checks and commit statuses. Put it in the environment as `GITHUB_TOKEN`; `GH_TOKEN` is used if that one is not set. The token is sent only to `https://api.github.com`. It is never printed and never written to a file.

## How many requests it costs

GitHub allows 60 requests an hour without a token. A run makes:

- 1 request for the repository;
- 1 for each page of 100 pull requests it looks through, and 1 more to find the end of the list (none of these with `--pulls`);
- 2 for each pull request's checks, and 2 more if a merged one has none at its merge commit;
- 1 more for each pull request with `--sizes` or `--pulls`;
- 1 more for every further 100 checks of one kind at a commit.

**Without a token, the default 30 pull requests need at least 62 requests, which is more than GitHub allows.** Set a token, use a short window, or name at most 11 pull requests with `--pulls` (that many fit even when every one needs its checks read twice). When GitHub says that too few requests are left for the checks, the command stops before it starts reading them.

## Limits

One run handles at most 300 pull requests, 10 pages of the list (if the window is not finished after the tenth, the run is refused rather than cut short), 1,000 check runs and 1,000 commit statuses at a commit, 20 seconds a request, 5 MB a reply, 5 minutes in all, and 4 requests at once. Past any of them it stops with one sentence and writes nothing. It never writes a partial file, and an earlier file stays as it was.

It sends requests only to `https://api.github.com`, to addresses it builds itself, and follows no redirect. If the repository was renamed, it says so and you run it again with the new name.

## Exit codes

0 when the file was written, 1 when GitHub refused, a limit was reached or the file could not be written, and 2 for bad arguments.
