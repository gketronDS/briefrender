# A voice for the video

By default the video has captions and no sound. The `voice` command makes or finds one audio file per scene; `render` then times the scenes from those files and adds them as one audio track.

```
npm run cli -- voice <folder> --driver say|files|silence [--voice <name>]
npm run cli -- render <folder>
```

Run `voice` after `plan`. It needs ffprobe, which comes with FFmpeg. It makes no network call and costs nothing.

## Drivers

| Driver | What it does |
| --- | --- |
| `say` | Speaks with the `say` program of macOS, free and offline, into `voice/say/<scene id>.aiff`. `--voice` names a voice; without it, the plan's `voice_id` is used, or else the Mac's own setting. |
| `files` | Uses your recordings: `voice/<scene id>.wav`, `.m4a`, `.mp3` or `.aiff`, one for every scene that has narration. The scene ids are in `plan.json`. |
| `silence` | Writes silence of the planned length into `voice/silence/<scene id>.wav`, to try the audio path without a voice. |

There is no paid voice yet. The place for one is marked in `apps/media-executor/src/voice/voice-driver.ts`; it must sit behind the same cost approval as `plan`.

`say` was written and tested on Linux against a stand-in program. It has not yet been run on a Mac.

## voice.json

`voice` writes `voice.json` when every scene with narration has its audio. Each entry holds `scene_id`, `file`, `sha256`, `duration_ms`, `driver`, `voice` and `narration_sha256`.

A second run keeps a scene when its narration, driver, voice and audio file are all unchanged, and makes only the others. Two recordings for one scene (say `scn_01.wav` and a new take `scn_01.m4a`) are always refused, also when one of them was used before: delete the one you do not want. A changed planned length alone does not remake a `silence` clip; delete `voice.json` to start again.

A recording that looks damaged is still used. `voice` and `render` print a `Warning:` line that names the scene, its entry gets `maybe_damaged`, and `render-report.json` lists the scene under `audio.maybe_damaged_scenes`. The signs are a stated length that does not match the sound, or sound that cannot be decoded. A whole file can show the first sign too, for example an MP3 with a varying bit rate and no stated length. Damage inside a WAV or AIFF cannot be seen: any bytes are valid sound there.

## What render does with it

- A scene with audio lasts as long as the audio, rounded up to a whole frame, plus 6 frames (0.2 s). The plan's estimate is not used.
- The camera moves are stretched or shortened by the same proportion, and the captions share out the new length.
- A scene with no narration is silent and keeps its planned length.
- The track is AAC, 48 kHz, mono, 192 kb/s. A stereo recording is mixed down to mono.
- After the export, the audio must be as long as the video to within one frame, or the video is not kept.

`render --no-voice` ignores `voice.json`. With no `voice.json`, the video has no audio stream.

Limits: one scene's audio lasts at most 120 seconds and its file is at most 100 MB. The limits of 60 scenes, 600 seconds and 1,000 camera segments count the audio's lengths.

## When render refuses

`render` checks every entry before it writes anything. It refuses when the narration was edited, a scene has narration but no audio, an audio file changed or went missing, a path leads outside the folder (by name or by a link), or a length is unusable. Each refusal is one line that names the scene. Run `voice` again, or render with `--no-voice`.
