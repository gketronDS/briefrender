# Collecting what a GitHub repository delivered

A pull request's own description says what its author meant to do. It does not say whether the change was merged, or whether its checks passed. This command writes down that state, so that [`draft`](client-update.md) can make a brief from it and [`facts`](facts-against-the-record.md) can check a video's claims against it.

```
npm run cli -- collect github <owner>/<repo> --out <folder> [--since <date>] [--until <date>] [--pulls <n,n,...>]
```

For example:

```
npm run cli -- collect github example-org/example-repo --out path/to/job --since 2026-03-01 --until 2026-03-31
```

It writes `repository-evidence.json` into the folder (creating the folder if needed, and replacing an earlier file) and prints how many pull requests were merged, open and closed without merging, how the checks ended for the merged ones that reached the default branch, how many were merged elsewhere and into which branches, which were reverted, how many are in a release, and how many requests it made. It only reads from GitHub.

## Which pull requests

- `--since` and `--until` are days in UTC, and both are inside the window. Either can be left out. A merged pull request is placed by the time it was merged, one closed without merging by the time it was closed, and an open one by its latest update.
- With no dates, it takes the 30 most recently updated pull requests. Without a token it takes the newest 8, because more might not fit in the requests GitHub allows, and prints `No token: reading the newest 8`.
- `--pulls 12,15` reads exactly those numbers instead. It cannot be combined with dates.

The file says how its list was made, so that a part is never taken for the whole:

- `selection` is `newest` (with the `count`), `window` (with `since` and `until`) or `numbers` (with the numbers).
- `complete` is `false` when a limit cut the list short, and `incomplete_reason` says which. `newest_limit` means the repository has more pull requests than the newest that were read. `request_limit` means that GitHub's limit on requests stopped the run; `not_read` then lists the numbers that are missing.
- `complete` is about the list only. `true` means that no pull request the selection covers was left out. It does not mean that these are all the repository's pull requests: read it together with `selection`. Nor does it mean that all their checks could be read: look for the summary `unavailable` as well.

Every other limit refuses the run instead of cutting the list.

If GitHub's request limit stops a run after at least one pull request was read, the command writes what it has to `repository-evidence.partial.json` instead, says so, and ends with exit code 1. An earlier `repository-evidence.json` stays as it was. A later whole run does not remove the partial file.

## What it reads

For each pull request: the number, title, state, draft flag, times, target branch, commits, author's login, labels, and the checks. It does not read or store the description, the comments or the code.

For a merged pull request it also records whether the change reached the repository's default branch (`reached_default_branch`: `true`, `false`, or `null` for not known). One merged into the default branch has. For one merged into any other branch, GitHub is asked whether the default branch contains the merge commit. If GitHub cannot answer, or its answer is too large, the file says `null`.

Checks are GitHub's check runs and the older commit statuses together. For a merged pull request they are read at two commits and recorded apart: `checks.merge_commit`, the merged result, and `checks.head_commit`, the last commit of the pull request's own branch, where most projects run their tests. For any other pull request only `checks.head_commit` is read.

When the same check ran more than once at a commit, only its latest run counts. A later run that was skipped, neutral, stale or cancelled gave no verdict, so it does not replace an earlier one. If a workflow has several jobs with one name, a later run replaces an earlier one only when it has at least as many of them, each with a verdict; otherwise both count. The same check means the same name from the same app and, for GitHub Actions, the same workflow started by the same event on the same branch or tag. Two workflows that use one name are two checks. If GitHub does not say which workflow a run belongs to, every run counts.

| `summary` at a commit | Meaning |
| --- | --- |
| `failed` | at least one check failed, ended in an error, timed out, was cancelled, could not start or needs someone to act |
| `pending` | none failed, but at least one has not finished, or ended with a result this command does not know |
| `passed` | at least one succeeded, and the rest succeeded, were skipped, were neutral or were stale |
| `none` | there are no checks, or all were skipped, neutral or stale |
| `unavailable` | the checks could not be read, so nothing is known; `unavailable_reason` says why: `commit_not_found` means that GitHub no longer has the commit |

For a merged pull request it also records what became of the change. The file has two more fields for it:

| `release.state` | Meaning |
| --- | --- |
| `released` | a published GitHub release contains the merge commit; `tag` names the first one found |
| `not_released` | the repository publishes releases, and none published since the merge contains the merge commit |
| `unknown` | the repository publishes no releases, GitHub could not answer, none of the first 3 releases after the merge has it and there are more, the pull request's own commit was pushed to the branch, so that an older release may have it, or the 100 newest releases do not reach back to the merge |

A prerelease, such as a beta, does not count as a release. The newest 100 published releases are listed under `releases`. GitHub's deployment records are not read, because a workflow job can make one without anything reaching a customer.

| `revert.state` | Meaning |
| --- | --- |
| `reverted` | a later commit in the default branch says that it reverts the whole change, and no message after it names the change or the revert; `commit` and `committed_at` tell with which commit that came into the default branch, which is the merge when the revert had a pull request |
| `not_found` | no commit message read from the default branch speaks of reverting it |
| `unknown` | a message speaks of reverting the change, but perhaps only a part of it was undone or it was put back; the newest 500 commits do not reach back to the merge; GitHub could not answer; or the change is not known to be in the default branch |

A message shows a revert when it has the sentence `This reverts commit <the merge commit>` as Git writes it, or `Reverts <owner>/<repo>#<number>` or `Reverts #<number>`, and the sentence ends there. A commit may be shortened to 7 characters. The answer is `unknown` when a message speaks of reverting the change in any other way: with more words, with only its title in quotes, or by naming one commit of the pull request, because then only a part may have been undone. It is also `unknown` when the message that reverts the change names it again elsewhere.

After a revert, any later message that names the change, its title together with a word such as "Reapply", the revert, its pull request or the merge that brought it in gives `unknown`: the change may be back, and a person has to look. So does a later revert of a newer pull request that no commit names. The messages are not stored.

These two are read last. If GitHub refuses or its request limit is reached there, the answers are `unknown` and the run still succeeds. A file from before they were collected does not have the fields: nobody looked.

`unavailable` is recorded only when GitHub says that it does not have the commit (HTTP 422). If it answers that it cannot find the checks (HTTP 404), the run stops, because that can also mean that the token may not see them.

A commit that is gone does not stop the run: the other pull requests are still read, and the command names the ones whose checks are not known. A missing permission or a reached request limit does stop it, until every pull request has been read.

## What each state means

`assessDelivery` (in `apps/orchestrator/sources/github/assess-delivery.ts`) turns a recorded pull request into one of these, with a sentence a client could read. The first one that fits, from the top, is the answer. Days are UTC days, and the year is added when it is not the year of the collection.

| Assessment | Meaning | Example |
| --- | --- | --- |
| `in_progress` | still open | Still in progress; it has not been merged. |
| `dropped` | closed without being merged | Closed on 12 March without being merged. |
| `merged_elsewhere` | merged into another branch, and the default branch does not contain the merge commit | Merged into feature/part-1 on 12 March; its merge commit is not in main. |
| `merged_reach_unknown` | merged into another branch, and GitHub could not say whether the default branch contains the merge commit | Merged into feature/part-1 on 12 March; whether its merge commit is in main is not known. |
| `delivered_then_reverted` | in the default branch, but a later commit there says that it reverts the change | Merged on 12 March, then reverted on 14 March. |
| `delivered_checks_failing` | in the default branch, but a check did not pass at one of the two commits, or at both | Merged on 12 March, but 1 of its 2 checks did not pass at the merged commit. |
| `delivered_checks_pending` | in the default branch, but a check was not finished, or its result is not recognised | Merged on 12 March, but 1 of its 2 checks had no result yet at the merged commit. |
| `delivered_checks_unavailable` | in the default branch, but GitHub no longer has one of the two commits, and no failure is known | Merged on 12 March, but GitHub no longer has the merged commit, so what its checks said is not known. |
| `delivered_and_checked` | in the default branch, and the checks passed at the merge commit | Merged on 12 March; its 3 checks passed at the merged commit. |
| `delivered_checked_before_merge` | in the default branch; the checks passed before the merge, and none gave a verdict on the merged result | Merged on 12 March; its 3 checks passed on the last commit before merging; none ran on the merged result. |
| `delivered_unchecked` | in the default branch, and no check gave a verdict | Merged on 12 March; no checks were found for it. |

A branch name in a sentence is shown as GitHub gave it. Escape it before printing it in a terminal.

## What it cannot know

- A revert is found only by its commit message. A change that was undone by hand, in part, or with another message still shows as delivered. If a pull request was merged by rebasing, a revert of one of its earlier commits is not found, and neither is one of a commit made more than an hour before the first merge in the file.
- When `revert.state` is `unknown`, the assessment does not say so: the change is described as merged. Look at the field, or at the line `Not known whether reverted` that the command prints.
- A revert's own pull request is a merged pull request too, and shows as delivered.
- "In a release" does not mean that customers use it. A repository that ships several products can put a change in a release of another one, and a project that ships without GitHub releases shows `unknown`. A release can also hold a change together with its revert.
- `not_released` is about the merge commit. A change that was copied into a release (a cherry-pick), or a release whose tag was moved after it was published, is not noticed.
- Checks that ran only on the pull request's own last commit say nothing certain about the merged result.
- Commits pushed without a pull request are not listed.
- If two pull requests have the same branch and last commit but different target branches, GitHub does not say which one a workflow run belongs to. The later run is then taken for a second run of the earlier one.
- "Passed" means that the checks GitHub knows about passed, not that the software works.
- Whether a change reached the default branch is decided by its merge commit. If its branch was later squashed or rebased into the default branch, the content is there but the commit is not, so it still shows as `merged_elsewhere`.
- A project that releases from a branch other than its default branch is judged by the default branch all the same.
- The file describes the moment in `collected_at`. A pull request that changes while the command is reading the list can be missed; run it again if the repository is busy.

## Giving it a token

A public repository can be read without a token. A private one needs a token that may read the repository's contents, pull requests, checks and commit statuses. If it may also read Actions, a second run of a workflow can be told from another check with the same name. Put it in the environment as `GITHUB_TOKEN`; `GH_TOKEN` is used if that one is not set. The token is sent only to `https://api.github.com`. It is never printed and never written to a file.

## How many requests it costs

GitHub allows 60 requests an hour without a token. A run makes:

- 1 request for the repository;
- 1 for each page of 100 pull requests it looks through, and 1 more to find the end of the list (none of these with `--pulls`);
- 4 for a merged pull request's checks (2 if the merge made no commit of its own, or GitHub names none), and 2 for any other's;
- 1 more for each commit where GitHub Actions ran a check of the same name more than once;
- 1 more for one merged into a branch other than the default one, so at most 7 each;
- 1 more for each pull request named with `--pulls`, so at most 8 each;
- 1 more for every further 100 checks of one kind at a commit;
- when a merged pull request was read: 1 for the releases, 1 for each 100 commits in the default branch since an hour before the first merge, and 1 more when they fill the last page exactly (at most 5), and at most 3 for each merged pull request to look for its release. These come last and are left out when the allowance is used up.

Before it starts on the pull requests, the command compares the least they can need with what GitHub says is left, and stops with one sentence if even that does not fit. It is not stopped for requests it may not need. With a full allowance, up to 7 numbers with `--pulls` fit without a token, unless a commit has more than 100 checks of one kind. The newest 30 need a token.

## Limits

One run handles at most 300 pull requests, 10 pages of the list (if the window is not finished after the tenth, the run is refused rather than cut short), 1,000 check runs and 1,000 commit statuses at a commit, 20 seconds a request, 5 MB a reply (50 MB for a page of the list, because GitHub sends every description with it), 5 minutes in all, 4 requests at once, 100,000 checks in the whole file, and 20 MB for the file itself as it is written. Reading the releases may also take 50 MB. Past any of these limits it stops with one sentence and writes nothing, and an earlier file stays as it was. Only GitHub's own request limit leaves a partial file, as described above. While the releases and reverts are read, no limit stops the run: the answers it could not get are `unknown`.

It sends requests only to `https://api.github.com`, to addresses it builds itself, and follows no redirect. A repository whose default branch has a name with other characters than letters, digits, `.`, `_`, `-` and `/` is refused, because the name goes into an address. If the repository was renamed, it says so and you run it again with the new name.

The output folder is checked before the first request.

## Exit codes

0 when the file was written, 1 when GitHub refused, a limit was reached before every pull request was read (also when a partial file was written) or the file could not be written, and 2 for bad arguments.
