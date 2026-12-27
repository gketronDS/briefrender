# Camera cases recorded from the reference

`camera-cases.json` holds results of the Python reference's own camera functions, so the
TypeScript camera (`packages/render/src/camera.ts`, `frame-time.ts`) can be checked against
them case by case. It is data, never edited by hand: to change it, record it again.

## Origin

- Reference repository: aacc, branch `dev`, commit `6b93724`.
- Functions: `pipeline/zoompan.py`: `viewport_for_bbox`, `_timeline`, and the frame count in
  `compile_focus_order` (`max(1, round(duration * fps))`), at fps 30.
- Recorded with Python 3.13.18 and pydantic 2.12.5 (the file's `origin` field says the same).
- The recording script is kept outside this repository (no Python is committed). It was run
  from the reference's checkout, which it does not change:

  ```bash
  cd <aacc checkout> && uv run python <campaign folder>/parity/record_camera_reference.py \
      --out packages/render/fixtures/reference \
      --charts-fixture apps/orchestrator/fixtures/reference/charts.standard.json
  ```

  A second run into another folder gave a byte-identical file.

## What is in it

- `viewport`: 12 boxes and the viewport (`zoom`, top-left `x`, `y`) the reference gives each;
  `input: null` means no box.
- `scene_frames`: 8 scene durations in seconds and their frame counts.
- `timeline`: 19 lists of camera moves with a scene duration, and the back-to-back segments
  (`start_frame`, `end_frame`, `from`, `to`) the reference makes of them. The last three are
  the three scenes of the recorded `charts` plan.

Boxes are fractions of a 16:9 slide. For a 16:9 slide the render code's mapping from slide to
frame fractions changes nothing, so the cases apply as they are.
