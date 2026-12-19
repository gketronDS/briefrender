# Recorded reference runs for the plan step

These files are what the Python reference produced for each fixture deck. The step 2 parity tests replay them: the TypeScript stages are fed the recorded model replies and must produce the same prompts, the same annotated deck and the same `VideoPlan`.

## Origin

- Repository `aacc`, branch `dev`, commit `6b93724`.
- Script: `record_plan_reference.py` (Python, not committed; it lives outside this repository at `/home/claude/campaign/mvp/parity/`).
- Command:

  ```bash
  cd /home/claude/aacc-dev && uv run python /home/claude/campaign/mvp/parity/record_plan_reference.py \
      /home/claude/wt/plan/apps/media-executor/fixtures/decks /home/claude/wt/plan/apps/orchestrator/fixtures/reference
  ```

- Python 3.13.18, pydantic 2.12.5.
- Input decks: `apps/media-executor/fixtures/decks/<deck>.deck.json`, the same files the TypeScript reads.
- No model, network or key was used. A stand-in gateway recorded every call and answered from a script.

## Files

- `<deck>.<scenario>.json`: one run of the reference's `annotate_deck` and `plan_deck` (`job_id` is `parity`). It holds `calls` (every gateway call in order), `annotated_deck` and `video_plan`.
- `function-cases.json`: results of the reference's own planning functions for fixed inputs.
- `python-text-cases.json`: results of the Python built-ins and helpers whose text behaviour the TypeScript must copy (`repr`, `json.dumps`, `round`, `format`, `str.split`, and so on).

## Scenarios

- `standard`: well-behaved replies. One scene per unit, narration that cites real evidence ids.
- `messy`: the replies a careless model could give. Padded annotation text, an outline that repeats and invents ids, narration that cites unknown evidence ids (so the retry and the plan note run), blank sentences and an over-long reply.
- `fallback`: an outline with no scenes, so the reference falls back to one scene per featurable unit.

## Prompts are recorded before the gateway adds the schema

Each `prompt` is exactly what the reference passed to its gateway. The reference's real gateway then appends a block of JSON-schema text to it. That block is not recorded here: the TypeScript asks for structured output instead (difference (a) in the README's "Known differences from the reference (step 2)").

## Never edit by hand

All files are written together by one run of the script. To change one, change the script and regenerate every file; a second run into another folder must produce no difference (`diff -r`).
