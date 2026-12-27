# Recorded reference runs for the plan step

These files are what the Python reference produced for each fixture deck. The step 2 parity tests replay them: the TypeScript stages are fed the recorded model replies and must produce the same prompts, the same annotated deck and the same `VideoPlan`.

## Origin

- Repository `aacc`, branch `dev`, commit `6b93724`.
- Script: `record_plan_reference.py` (Python, not committed; it is kept outside this repository, next to the planning notes for step 2).
- Command, run from a checkout of the reference at that commit (`<reference checkout>`), with this repository at `<this repository>`:

  ```bash
  cd <reference checkout> && uv run python <folder holding the script>/record_plan_reference.py \
      <this repository>/apps/media-executor/fixtures/decks <this repository>/apps/orchestrator/fixtures/reference
  ```

- Python 3.13.18, pydantic 2.12.5.
- Input decks: `apps/media-executor/fixtures/decks/<deck>.deck.json`, the same files the TypeScript reads.
- No model, network or key was used. A stand-in gateway recorded every call and answered from a script.

## Files

- `<deck>.<scenario>.json`: one run of the reference's `annotate_deck` and `plan_deck` (`job_id` is `parity`). It holds `calls` (every gateway call in order), `annotated_deck` and `video_plan`.
- `function-cases.json`: results of the reference's own planning functions for fixed inputs.
- `python-text-cases.json`: results of the Python built-ins and helpers whose text behaviour the TypeScript must copy (`repr`, `json.dumps`, `round`, `format`, `str.split`, and so on).
- `plan-edit-cases.json`: results of the reference's `update_plan` for accepted and refused edits. Written by its own script, `record_plan_edit_reference.py`; see "Plan edits" below.

The fact check has its own three files, written by `record_fact_check_reference.py` (also not committed, run the same way with this folder as its only argument). It reads the twelve runs above and runs the reference's `check_plan` with no gateway:

- `fact-check-runs.json`: the report for each of the twelve recorded plans, as `{deck, scenario, report}`.
- `fact-check-cases.json`: the report for small made-up plans, as `{name, plan, report}`; the name says which rule the plan is about.
- `fact-check-text-cases.json`: results of the reference's `_numbers_in` and `_norm`, as `{function, input, output}`.

## Scenarios

- `standard`: well-behaved replies. One scene per unit, narration that cites real evidence ids.
- `messy`: the replies a careless model could give. Padded annotation text, an outline that repeats and invents ids, narration that cites unknown evidence ids (so the retry and the plan note run), blank sentences and an over-long reply.
- `fallback`: an outline with no scenes, so the reference falls back to one scene per featurable unit.

## Prompts are recorded before the gateway adds the schema

Each `prompt` is exactly what the reference passed to its gateway. The reference's real gateway then appends a block of JSON-schema text to it. That block is not recorded here: the TypeScript asks for structured output instead (difference (a) in the README's "Known differences from the reference (step 2)").

The recorded words are each prompt's first version. When a prompt gets a new version, `director/testing/todays-wording.ts` takes the recorded values out of these prompts and puts them into today's words before the tests compare; the files stay as they are.

## Never edit by hand

All files of a script are written together by one run of it: the twelve runs and the two case files by the first, `plan-edit-cases.json` and the three fact-check files each by its own. To change one, change its script and regenerate every file of that script; a second run into another folder must produce no difference (`diff -r`).

## Case shapes

The case files are lists of `{function, input, output}`. **Number rule: every JSON number in a case is a Python float, so a consumer must treat it as one (`1` in the file means `1.0`; JSON cannot tell them apart), except the integer fields marked "int" below and two outputs that are integers: `round(x)` with no digits, and `derive_target_duration([])`, which is `[0, 0]`.** The case outputs assume the featurability threshold 0.45 (the reference's `plan.py` takes it from `annotate.py`).

`function-cases.json` (the reference's own functions):

| function | cases | input | output |
|---|---|---|---|
| `scene_target_seconds` | 8 | int: number of featured elements (0 to 7) | float |
| `derive_target_duration` | 4 | list of int featured counts | `[lo, hi]`, floats; for `[]` it is `[0, 0]`, ints (Python's `sum([])` is the int 0) |
| `trim_to_word_budget` | 6 | `{text: string, max_words: int}` | string |
| `padded_bbox` | 5 | `{x, y, w, h}`, floats | `{x, y, w, h}`, floats |
| `build_focus_order` | 7 | `{elements: [{id, bbox: {x, y, w, h}}], duration: float}` | list of CameraMove dumps (`kind`, `element_id`, `bbox`, `start`, `duration`) |
| `_normalize_scene_groups` | 9 | `{deck: fixture deck name, annotation: "standard", outline: {outline, scenes: [{unit_ids, featured_element_ids, summary}], dropped_unit_ids}}`; the deck is that fixture's annotated deck from its `standard` run | list of `[unit_ids, featured_element_ids]` |

`python-text-cases.json` (Python built-ins and helpers):

| function | cases | input | output |
|---|---|---|---|
| `sanitize_for_prompt` | 6 | `{text: string, max_len: int}` | string |
| `repr` | 24 | any JSON value (numbers are floats) | string |
| `json.dumps` | 24 | any JSON value (numbers are floats) | string |
| `round` | 10 | `{x: float, ndigits: int or null}` | float when `ndigits` is an int; int when it is null (`round(x)`) |
| `format` | 7 | `{x: float, spec: ".2f" or ".0f"}` | string |
| `str.split` | 7 | string | list of strings |
| `str.strip` | 7 | string | string |
| `sentence_split` | 6 | string (the annotator's `re.split(r"(?<=[.!?])\s+")`, keeping parts where `s.strip()` is non-empty) | list of strings |
| `_verbatim` | 5 | any JSON value (numbers are floats) | string (`str(v)` unless `v` is a string) |

The recording script fails if a number that should be a float is written as an int.

## Plan edits

`plan-edit-cases.json` is written by `record_plan_edit_reference.py` (Python, not committed, kept next to the script above), run the same way with this folder and the output file as its two arguments. It reads `basic-shapes.standard.json` and drives the reference's `update_plan` against an in-memory store. Running it again must give the same bytes.

- `plans`: the two plans the cases start from. `plain` is the recorded `basic-shapes.standard` plan; `checked` is that plan at revision 3 with a voice, a fact check, measured narration audio and unknown fields.
- `cases`: `name`, `plan` (a key of `plans`), `earlier_edits` (applied first), then the edit itself (`base_revision`, `ops`) and its `outcome`.
- `outcome.status` is `edited` (with only the top-level fields and scenes that changed), `invalid_ops`, or `conflict` (with the plan's `current_revision`).
