# Source cases

A source case tests Briefrender from the material a customer would hand over to the finished video. It says what goes in, who the video is for, and what the video must and must not claim. A program can read it, and so can a person.

```
npm run cases -- path/to/BR-EVAL-004
```

This checks a case and says what it still needs. It is free, sends nothing and changes nothing. It is all that exists so far: **no command runs a source case through Briefrender yet.**

## Three separate things

| | Holds | Changes when |
| --- | --- | --- |
| The case | the material, the task and the expected facts | the owner corrects what is expected |
| The rubric (not built yet) | how each kind of claim is judged, by code, by a model or by a person | a better way to judge is found |
| The experiment record (not built yet) | what happened in one run, with every version used | never |

So a better judge never needs a changed case, and a corrected case never changes how the others are judged. Each has its own version.

## A case is a folder

```
BR-EVAL-004/
  case.json
  sources/
    CHANGELOG.md
    src/export-invoices.js
```

| Part of `case.json` | What it says |
| --- | --- |
| `metadata` | The main capability the case tests and the others it touches, how hard it is, and its `family`. Cases made from the same material share a family. |
| `input` | Every source file with its SHA-256 fingerprint. A `kept_file` is in the folder. A `git_file` may not be copied here, for example because it has no licence, so only its address and commit are kept. |
| `task` | Audience, objective, length, and what the viewer should know afterwards. |
| `claims.required` | What the video must say. `exact` lists numbers, names and ids that code can look for. |
| `claims.optional` | What the video may say. Leaving it out is not a failure. |
| `claims.prohibited` | What the video must not assert, in any words. `also_said_as` gives a judge examples. `never_say` is only for words that are wrong in every sentence, because code fails them on sight. |
| `claims.unresolved` | What the sources do not settle, and what Briefrender should do about it. |
| `claims.ambiguous_words` | Words that are right in one sentence and wrong in another, with when they are which. Code points a reader to them and never decides. |
| `creator_warnings` | What the person making the video must be told. It is judged apart from the video: a correct video can still hide a dangerous conflict from its maker. |
| `decisions` | Editorial questions for the owner. Until all are answered, the case is a draft. |
| `provenance` | Where the material comes from, who may use it, and whether it may be published. |
| `description` | The case in ordinary prose, for people. |
| `approval` | Who approved the case, when, and the fingerprint of what was approved. |

## Evidence

Each required claim quotes the words that support it and says where they are. The quote is copied when the case is written, never fetched during a run. The command looks the quote up:

| `locator.type` | Checked by code |
| --- | --- |
| `line_range`, `notebook_cell`, `json_pointer` | yes |
| `pdf_page`, `slide_shape`, `place` | not yet: a person looks the quote up and sets `seen_by_person` to `true` |

A quote that is at its place does not prove that it supports the claim. That is judged by the person who approves the case.

## From draft to benchmark

1. **Draft.** Anybody can write one, also from a correction or a failure in real use.
2. **Approved.** The owner has answered every decision and agrees with the claims. `approval` then holds the fingerprint that the command printed. If any part of the case changes, the fingerprint no longer fits and the case is a draft again. Raise `version` with every change after an approval. The command cannot tell when you forget, so results must name a case by its fingerprint as well.
3. **Runnable.** Approved, every source file is here with the right fingerprint, and every quote was found by code or looked up by a person.

Only a runnable case may be used to call a version better or worse. The fingerprint catches quiet changes. It does not prove who approved a case: only the owner's own merge does.

## Add a case

1. Make a folder named after a free id, with the files in `sources/`. Never use a customer's material: invent it, or use something that is already public and may be used this way.
2. Copy the `case.json` of another case and write every part anew. Get a fingerprint with `shasum -a 256 <file>`.
3. Run the command until it finds no problem.
4. Give it to the owner with its open decisions.

The exact rules are in `apps/orchestrator/source-cases/case-schema.ts`.
