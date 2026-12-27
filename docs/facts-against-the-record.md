# Facts against the record

A brief gives every fact a source, and a person or an agent may have typed that source by hand. This command compares the sources with what `collect` read from GitHub, so that a wrong state or commit id is noticed before it is in a video.

```
npm run cli -- facts <folder>
```

It reads two files in the folder and writes a third:

| File | Written by | What it holds |
| --- | --- | --- |
| `deck.json` | `brief <brief.json> --out <folder>` | every fact of the brief, with its source, under `source.facts` |
| `repository-evidence.json` | `collect github <owner>/<repo> --out <folder>` | what GitHub said about each pull request, and when |
| `facts-check.json` | this command | the outcome of each fact, the counts, and which two files were compared |

No model is asked and nothing is sent over the network.

## The outcomes

Each fact gets one line and one outcome. What is compared depends on the kind of its source.

| Outcome | Meaning |
| --- | --- |
| `agrees` | a pull request is in the record with the same state and the same head commit, or a count names the same pull requests as the record |
| `differs` | the record says something else: another state, another head commit, another count, or failed checks at a commit where the fact says no test failed |
| `not in the record` | the record does not list that pull request, or one that a count names |
| `consistent` | the record knows the commit, and what it says there fits the fact, but it does not hold all that the fact says; or a record of chosen numbers gives the counted pull requests the same state |
| `not compared` | the record has nothing to compare the fact with |

An example of each:

```
f_index: agrees. The record says pull request 3 was merged, with the same head commit (aaaaaaa30000). Merged on 22 December; its 1 check passed at the merged commit.
f_export: differs. The fact says pull request 5 was merged, and the record says it was open.
f_old: not in the record. The record does not list pull request 412: it covers pull requests from 21 to 24 December 2026.
f_tests: consistent. The record says the checks at commit bbbbbbb30000 passed. The fact's totals (116 passed, 0 failed) are not in the record and were not compared.
f_quote: not compared. A person said so ("A. Person"); the record cannot confirm that.
```

By kind of source:

- **`pull_request`**: `agrees`, `differs` or `not in the record`. Another head commit usually means that the pull request changed after the fact was written, but a typing mistake looks the same. When a merged one agrees, the record's own sentence follows, because "merged" does not say that the change reached the default branch or that its checks passed.
  When the fact gives a title and the record has another, the line shows both and the result counts it. That is only a note and changes no outcome, because people edit titles after the fact is written. Spaces around a title are ignored; everything else must be the same.
- **`test_run`**: for a fact that counts at least one passed test and no failed one, `consistent` when the checks at that commit passed, and `differs` when one of them did not pass. With no checks, unfinished checks, or a commit that the record does not know or GitHub no longer has, it is `not compared`. A fact that counts a failed test, or no test at all, is always `not compared`: the line shows what both sides say, and they may be about different runs.
- **`git_commit`**: `consistent` when it is the head or merge commit of a pull request in the record, else `not compared`.
  The line of a `test_run` or `git_commit` fact also says when the commit's pull request was merged but its merge commit is not in the default branch, or not known to be.
- **`delivery_count`**, which [`draft`](client-update.md) writes: the command counts again. `agrees` when the record has the same pull requests in the states that the fact names. `differs` when the record has more of them, gives one another state, or is of another repository, or when the fact's value is anything but the number of pull requests it names. `consistent` when a record made with `--pulls` lists more of them, because such a record cannot say whether a count is complete. `not in the record` when only some of them are missing from it.
- **`file`, `document`, `statement`**: always `not compared`.

A commit id in a brief may be shorter than the record's, 7 digits or more. If it begins two commits in the record, nobody can tell which is meant, so the fact is `not compared` and the line asks for more digits. For a `pull_request` fact that also means that the run is not confirmed. A pull request whose state or head commit is different either way still `differs`.

## The result

```
Facts: 5 of 12 agree with the repository's record. 2 are consistent with it (test totals are not in the record). 5 were not compared (4 cite a document, 1 a person). The record was collected on 24 December 2026 at 07:12 UTC and covers pull requests from 21 to 24 December 2026.
```

It also says, whenever it is so:

- how many merged pull requests have a merge commit that is not in the default branch, or not known to be;
- how many merged ones were reverted later;
- how many delivered ones have checks that did not pass;
- how many delivered ones have checks without a final result;
- how many delivered ones have checks that are not known, because GitHub no longer has the commit;
- how many delivered ones have no checks, or none that gave a verdict;
- how many delivered ones were checked only before merging;
- how many facts give a pull request another title than the record does;
- that the record is not complete.

None of these changes an outcome. The first seven count every pull request that a fact leans on: one that a `pull_request` fact agrees with, one whose head or merge commit a `test_run` or `git_commit` fact cites, and one that a `delivery_count` fact counts when that count agrees or is consistent. Each pull request is counted once, however many facts lean on it. [Collecting from GitHub](collecting-from-github.md) explains the states behind them.

When a fact differs, or cites a pull request that the record does not list or that could not be compared, the line starts with `Facts: not confirmed.` and says how many facts there are of each. When the record does not list a pull request, the next line is the command that would collect every pull request the facts lean on:

```
Facts: not confirmed. 1 of 12 cites a pull request that the repository's record does not list. 5 agree with it. ...
To collect every pull request the facts lean on, run: npm run cli -- collect github example-org/example-repo --out path/to/job --pulls 113,125,412
```

That command replaces the record in the folder with one that lists only those numbers. So it names the missing pull requests and keeps the ones the facts already lean on: those that `pull_request` facts cite, those that `delivery_count` facts count, and those whose commits `test_run` and `git_commit` facts cite, as far as the present record knows them.

The facts that differ come after all this, last on the screen.

## Exit codes

| Code | When |
| --- | --- |
| 0 | at least one fact agrees or is consistent, none differs, every `pull_request` fact agrees, and every `delivery_count` fact agrees or is consistent |
| 1 | a fact differs, a cited or counted pull request is not in the record or could not be compared, nothing was compared, a file is missing or cannot be used, or the result cannot be written |
| 2 | bad usage |

Exit code 0 does not mean that every fact was confirmed. A fact of any other kind than those two that is `not compared` does not fail the run: one about a file, a document or a person, a commit that the record does not know, or a test run that counts failures. Read the counts. A `deck.json` over 5 MB, one that was not made from a brief, or a `repository-evidence.json` over 20 MB is refused before it is parsed. After any refusal nothing is written, and an earlier `facts-check.json` stays as it was.

## What it cannot know

- **It trusts the record.** Nothing in `repository-evidence.json` is signed, so somebody who edits the file changes the answer.
- **It does not read the wording of a fact.** A fact whose statement says "all customers use it" and whose source is a merged pull request agrees, because only the source is compared.
- **Test totals, files, documents and what people said are not in the record.** A fact that says 116 tests passed is `consistent` when the checks at that commit passed, whatever the number is.
- **It does not know which repository the brief means.** Only a `delivery_count` names its repository. For the other kinds, a record of another repository shows up as facts that differ or are not in the record.
- **A record goes stale.** It describes one moment, which the result names. Run `collect` again for a newer one.

## Where the code is

- `apps/orchestrator/sources/github/compare-facts.ts` decides the outcomes. `compareFactsWithRecord` takes the facts and the evidence and returns a list; it opens no file, so another step can call it.
- `apps/orchestrator/sources/github/known-commits.ts` finds a commit by the beginning of its id.
- `apps/cli/src/facts-command.ts` reads (`facts-files.ts`), compares, writes and prints (`facts-summary.ts`).
- `packages/contracts/src/facts-record-check.ts` describes `facts-check.json`. `fact-check.ts` beside it is about something else: a plan's narration.
