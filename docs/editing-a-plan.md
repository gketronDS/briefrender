# Edit a plan without a model

`plan.json` holds the scenes of the video. You can change it with two commands that call no model, need no key and cost nothing:

- `inspect` lists what is in the folder: slides, elements, evidence, scenes, and the plan's revision and fingerprint.
- `edit` applies a list of changes to `plan.json`, all of them or none.

```
npm run cli -- inspect <folder> [--json]
npm run cli -- edit <folder> --ops <file.json> [--reassemble]
```

`<folder>` is the job folder that holds `deck.json` and `plan.json`.

## Example

**1. Inspect.** Read the values for the next edit, the scene to change, and the ids you may use.

```
npm run cli -- inspect my-job
```

```
Deck deck_7a11d20a815b8274: 3 slides
...
unit_2: picture 8304042e….png, title "Quarterly results"
  el_2_1: text, box x=0.1 y=0.133 w=0.4 h=0.133, "Quarterly results"
    evidence el_2_1:text:0 "Quarterly results"
  el_2_2: image, box x=0.5 y=0.133 w=0.2 h=0.267
  el_2_3: table, box x=0.1 y=0.467 w=0.8 h=0.267
    evidence el_2_3:table_cell:0.0 "Region"
    ...
    evidence el_2_3:table_cell:1.1 "42"
    ...
Plan plan_deck_7a11d20a815b8274: revision 0, 3 scenes, 9.0 s
For the next edit: "base_revision": 0, "base_fingerprint": "4c20e8911638e8a6bcef2a9f237f9c3f393042ad1e51eb025ca055ce5a3f092f"
...
scn_02: shows unit_2, 5.00 s, features el_2_3
  narration "The slide shows Region. The slide shows Sales Q1–Q2. The slide shows ."
  cites el_2_3:table_cell:0.0, el_2_3:table_cell:0.1, el_2_3:table_cell:0.2
```

**2. Write the ops** in a file, here `ops.json`. Copy `base_revision` and `base_fingerprint` from the line that `inspect` printed; they say which plan the ops are for.

```json
{
  "base_revision": 0,
  "base_fingerprint": "4c20e8911638e8a6bcef2a9f237f9c3f393042ad1e51eb025ca055ce5a3f092f",
  "ops": [
    { "op": "replace", "path": "/scenes/scn_02/element_ids", "value": ["el_2_1", "el_2_3"] },
    { "op": "replace", "path": "/scenes/scn_02/narration/text", "value": "These are the quarterly results. EMEA sold forty-two units and APAC sold thirty-one." },
    { "op": "replace", "path": "/scenes/scn_02/narration/evidence_refs", "value": ["el_2_1:text:0", "el_2_3:table_cell:1.1", "el_2_3:table_cell:2.1"] }
  ]
}
```

**3. Edit**, and let the command work out the scene's new duration and camera moves.

```
npm run cli -- edit my-job --ops ops.json --reassemble
```

```
Edited scn_02: element_ids, narration/text, narration/evidence_refs; reassembled: duration 5.00 s to 5.00 s, 6 camera moves
Plan plan_deck_7a11d20a815b8274: revision 1, 9.0 s
For the next edit: "base_revision": 1, "base_fingerprint": "29aef35ec0555e207c7d45f2241626a294d42c65199555febb04560b3325a279"
Wrote my-job/plan.json
```

**4. Render** the edited plan: `npm run cli -- render my-job`.

The next edit starts from revision 1. Applying the same file again is refused, because it was written for revision 0.

## Which plan the ops are for

An ops file fits exactly one plan. The revision alone cannot say which one, because every new plan starts at revision 0 and names its scenes `scn_01`, `scn_02` and so on. So the file also carries `base_fingerprint`, the SHA-256 of the plan's content. An edit is refused, and nothing is changed, when:

- the revision or the fingerprint is not that of `plan.json`. Run `inspect` again and redo the edit for the plan that is there now;
- the file has no `base_fingerprint`, as files written before this field existed. Run `inspect`, check that the ops fit the plan, and add the value.

`inspect` prints both values (with `--json` they are `plan.revision` and `plan.fingerprint`), and `edit` prints the ones for the edit after it. The layout of the file, the order of its keys and `fact_check` do not count, so an ops file still fits after `check`. Any other change does, also one made by hand in a text editor.

## What can be edited

Every op is a `replace`, and a scene is named by its id, never by its position.

| Path | Value |
| --- | --- |
| `/outline` | text |
| `/voice_id` | text, or `null` for no voice |
| `/scenes/<id>/narration/text` | text |
| `/scenes/<id>/narration/evidence_refs` | a list of evidence ids, each from an element the scene features |
| `/scenes/<id>/element_ids` | a list of elements of the slide the scene shows, each once |
| `/scenes/<id>/duration` | seconds, more than 0 |
| `/scenes/<id>/focus_order` | a list of camera moves |

Nothing else can be edited: scenes cannot be added, removed or reordered, and pictures, audio and ids belong to the pipeline.

A camera move is `{ "kind", "element_id", "bbox", "start", "duration" }`. `kind` is `hold`, `cut`, `pan`, `zoom_in` or `zoom_out`; `start` counts seconds from the start of the scene; `bbox` is `{ "x", "y", "w", "h" }` in fractions of the slide (0 to 1), not pixels. A box outside the slide is accepted, and `render` keeps the camera inside the frame.

`render` follows the box, not the element. A move that names an element but has no `bbox` therefore gets the element's box, with a little space around it, when the edit is applied. It is refused if the element is not on the slide the scene shows, or has no box there. A move with neither shows the whole slide (`pan`, `zoom_in`, `zoom_out`) or keeps the camera where it is (any other kind). `kind` is not checked: a misspelled one jumps to its box and stays there.

The plan must still be one that `render` can use: it was made from this deck, every scene lasts more than 0 seconds, and the video is at most 600 seconds long. If a path appears twice, the last value wins. One ops file can hold 500 ops and 1 MB, and one list 1,000 entries. The file must be UTF-8 text; a byte-order mark at its start is ignored.

If you change `element_ids`, check `evidence_refs` too: citations of an element the scene no longer features are refused.

## What `--reassemble` does

For each scene whose narration text or `element_ids` really changed, it recomputes `duration` and `focus_order` with the planner's own functions. The plan's `total_duration` is kept equal to the sum of the scenes, with or without this flag.

- A scene whose ops set `duration` or `focus_order` is left exactly as those ops made it, so set both if you set one.
- A scene lasts as long as its narration takes to speak (2.6 words a second), from 2 to 45 seconds. Your text is never cut, so more than about 117 words will not fit the longest scene at that speed.

Without `--reassemble`, the other fields of a scene stay as they were.

## What an edit leaves behind

An edit that changes narration text, `evidence_refs` or `element_ids` clears `fact_check` (sets it to `null`), so a check never describes words it did not read. Run `check` again.

Nothing else is changed or deleted. After `Wrote …` the command prints one line for each thing that still describes the earlier plan:

| It names | When | What to do |
| --- | --- | --- |
| the fact check | it was cleared | run `check` again |
| `video.mp4`, `manifest.json`, `captions.vtt`, `captions.srt`, `render-report.json` | the manifest was made from another revision | run `render` again |
| a scene's duration or camera moves | its words or elements changed without `--reassemble` | set them in another edit |
| a scene's camera moves | an op changed only its duration | set them in another edit |
| a scene's new duration | the folder has a `voice.json`, so the scene's audio sets its length and the video does not show the new one | render with `--no-voice`, or make a recording of that length (for silence, delete `voice.json`) and run `voice` again |
| the audio in `voice.json` | `voice_id` changed and `say` spoke with another voice | run `voice` again |
| a scene `--reassemble` skipped | an op set its duration or camera moves | set the other one too, if it no longer fits |
| a scene's `narration.audio`, or its entry in `voice.json` | the audio speaks the earlier words | record the voice again |

For example:

```
Wrote my-job/plan.json
The fact check was cleared, because it describes the earlier plan; run check again.
Scene "scn_02" was not reassembled, because an op sets its duration; its camera moves are as they were.
video.mp4 was made from revision 0 of the plan; run render again.
```

## When an edit is refused

The command prints one sentence per problem, changes nothing and exits with 1 (bad usage exits with 2). It is also refused when another program changes `plan.json` while the edit is being worked out.

Only one command at a time can change a plan. While `edit`, `check` or `plan` works on it, the folder holds `plan.json.lock`, and a second one of them is refused (`plan --preview` writes nothing and is not). The file is removed when the command ends, also after Ctrl-C. If the computer or the process was killed the file can stay behind; the refusal names it, and you can delete it once no command is running.

## What `inspect` shows

An element's, title's or evidence span's text is cut to 80 characters and shown on one line. Characters nobody can see are left out there, and written as `\uXXXX` in ids and narration. Evidence ids follow a pattern, so the ids of a large table can be written without seeing them: `<element id>:table_cell:<row>.<column>`, counted from 0. The title is the slide's first line of text; the deck does not mark titles.

The text form is for reading. It shows at most 20 evidence spans per element, 100 ids per list, 4,000 characters of narration, and about 100,000 characters each for the slides and for the plan, and says how much it left out. `--json` leaves out no slide, element, scene or id, and has the full narration and exact numbers, so use it when a program reads the result or when you copy a list back into an op.

## Differences from the reference

The edit rules come from the earlier Python version (`update_plan`), checked against recorded cases. The deliberate differences:

- **Extension:** `/scenes/<id>/element_ids` can be edited.
- **Extension:** `--reassemble`.
- **Extension:** an edit must carry `base_fingerprint`. The reference compares only the revision.
- An edit that changes narration text, `evidence_refs` or `element_ids` clears `fact_check`. The reference keeps the old result.
- `total_duration` always equals the sum of the scenes' durations, the length `render` produces. The reference leaves the old total.
- A camera move that names an element but has no box gets the element's box, or is refused if there is none. The reference stores it as it came, and it does nothing.
- Every edit made for an older revision is refused. The reference applies it when nobody has changed the same paths since, which needs its database of past changes; a folder keeps none.
- Evidence ids, element ids and camera targets must exist, and each scene must have a usable duration. The reference checks only the shape of a value.
- A `duration`, and every number inside a camera move (`start`, `duration` and the four of `bbox`), must be a JSON number. The reference also accepts `"5.5"` and `true`.
- A field missing from `plan.json` counts as its default and can be edited. The reference refuses to replace a missing field.
