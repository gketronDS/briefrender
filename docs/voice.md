# A voice for the video

By default the video has captions and no sound. The `voice` command makes or finds one audio file per scene; `render` then times the scenes from those files and adds them as one audio track.

```
npm run cli -- voice <folder> --driver say|files|silence [--voice <name>]
npm run cli -- voice <folder> --driver elevenlabs --voice <voice id> [--model <id>] [--confirm-cost <digest>]
npm run cli -- render <folder>
```

Run `voice` after `plan`. It needs ffprobe, which comes with FFmpeg. To add the sound, `render` needs a few more parts of FFmpeg than for a silent video; the README names them. Only `elevenlabs` uses the network and costs money, and only with `--confirm-cost`; see [Choosing a voice](choosing-a-voice.md).

## Drivers

| Driver | What it does |
| --- | --- |
| `say` | Speaks with the `say` program of macOS, free and offline, into `voice/say/`. `--voice` names a voice; without it, the plan's `voice_id` is used, or else the Mac's own setting. |
| `files` | Uses your recordings: `voice/<scene id>.wav`, `.m4a`, `.mp3` or `.aiff`, one for every scene that has narration. You can make them in the [script editor](script-editor.md#record-your-voice) or with any other program. The scene ids are in `plan.json`. |
| `silence` | Writes silence of the planned length into `voice/silence/`, to try the audio path without a voice. |
| `elevenlabs` | Speaks with a paid ElevenLabs voice, into `voice/elevenlabs/`. It keeps clips you edited there, and never replaces a recording of yours. |

The files that `say` and `silence` make have a part of their own hash in the name. A run that fails leaves the earlier `voice.json` and its files as they were; a run that succeeds removes the files it replaced.

`say` was written and tested on Linux against a stand-in program. It has not yet been run on a Mac.

## voice.json

`voice` writes `voice.json` when every scene with narration has its audio. Using a take in the script editor changes the entry of that one scene, so `voice.json` can then lack scenes that have no audio yet; `render` refuses such a folder and names them. Each entry holds `scene_id`, `file`, `sha256`, `duration_ms`, `driver`, `voice` and `narration_sha256`; an ElevenLabs entry also holds `model` and `timing_file`. Entries of different drivers can stand side by side.

A second run keeps a scene when its narration, driver, voice and audio file are all unchanged, and makes only the others. With `files`, a scene that has no recording keeps the ElevenLabs clip already paid for it, if there is one for the same narration. Two recordings for one scene (say `scn_01.wav` and a new take `scn_01.m4a`) are always refused, also when one of them was used before: delete the one you do not want. A changed planned length alone does not remake a `silence` clip; delete `voice.json` to start again.

A recording that looks damaged is still used. `voice` and `render` print a `Warning:` line that names the scene, its entry gets `maybe_damaged`, and `render-report.json` lists the scene under `audio.maybe_damaged_scenes`. The signs are a stated length that does not match the sound, or sound that cannot be decoded. A whole file can show the first sign too, for example an MP3 with a varying bit rate and no stated length. Damage inside a WAV or AIFF cannot be seen: any bytes are valid sound there.

## Takes

The script editor keeps every recording made there as a take, and lets you choose the one a scene uses.

- `voice/takes/<scene id>/take-<number>.wav` is the recording, as 48 kHz mono 16-bit WAV. Your browser records webm, ogg or mp4; FFmpeg converts it. A number is never used twice in a scene, and no take is ever changed or deleted by this program.
- `voice/takes/<scene id>/take-<number>.mp4` lies beside it when the take was recorded with a camera: the picture without sound, as H.264 in `yuv420p` with 30 pictures a second, at most 1280x720 and never enlarged, upright, with BT.709 colours and the tags that say so.
- `takes.json` lists the takes: `{ "format": "briefrender-takes/1", "takes": [...] }`. Each has `scene_id`, `number`, `file`, `sha256`, `duration_ms`, `narration_sha256` (of the scene's words when it was recorded) and `origin`: `recorded` in the editor, or `added`. A take that seemed to lose sound when it was saved also has `maybe_damaged`, and so has its entry in `voice.json` when you use it. A camera take has `video`: `{ "file", "sha256", "width_px", "height_px", "picture_count" }`.

A take must last from 0.3 to 120 seconds. Saving one does not change which audio a scene uses.

A camera recording is one file from the browser (webm or mp4, at most 300 MB), and its sound and picture have one clock. FFmpeg makes the WAV and the MP4 from it so that they start together and stay in step: silence fills a gap in the sound or a late start of it, a late first picture is held back to the start, and the last picture is held until the sound ends. If the recording holds no new picture for more than a second, the editor says so when it is saved. The MP4 is as long as the WAV to within one picture. Two minutes of a noisy 1280x720 picture took 27 seconds on 4 cores. If the recording holds no picture that can be used, its sound is kept as an ordinary take and the editor says so; without sound, nothing is saved. Nothing is saved either when FFmpeg itself fails, because the recording may be fine.

Using a take copies it to `voice/<scene id>.wav`, where the `files` and `elevenlabs` drivers look for your recordings, and changes the scene's entry in `voice.json`. A recording that you had put there yourself is first kept as a take with the origin `added` and its own ending; when you use it again, it goes back as, say, `voice/<scene id>.m4a`. If it cannot be kept (it is not sound of at most 120 seconds, say, or a link that leads outside the folder), nothing is changed.

When the words of a scene change after its take was recorded, `voice --driver files` and `voice --driver elevenlabs` (its preview too) refuse and name the scene, and nothing is sent. Record it again, or choose the take again in the editor if it still fits; `voice.json` then says that it is used for the new words. This holds only for takes. A file that you put in `voice/` yourself counts as recorded for the words the scene has when `voice` runs.

When a scene stops using a recording, the file in `voice/` is removed and the take stays. `voice --driver elevenlabs` then finds the audio already paid for the scene, or counts the scene as one to send. When no scene has audio any more, `voice.json` is removed, and `render` makes a silent video again.

A `takes.json` that is damaged is never written over: repair it, or move it out of the folder. While a take is added, the file `takes.lock` keeps a second editor from changing the list; if a killed program left it behind, the editor says so, and you can delete it. A folder can list 1,000 takes. A take uses about 6 MB a minute, and with a picture up to 40 MB more, so delete the job's `takes.json` and `voice/takes` when you no longer need them.

## What render does with it

- A scene with audio lasts as long as the audio, rounded up to a whole frame, plus 6 frames (0.2 s). The plan's estimate is not used.
- The camera moves are stretched or shortened by the same proportion, and the captions share out the new length by word count. With an ElevenLabs clip each caption instead starts with its first word and stays through short pauses (up to one second). If the word times cannot be used, a `Note:` line says why and the word count is used.
- A scene with no narration is silent and keeps its planned length.
- The track is AAC, 48 kHz, mono, 192 kb/s. A stereo recording is mixed down to mono at the same loudness.
- After the export, the audio must be as long as the video to within one frame, or the video is not kept.

`render --no-voice` ignores `voice.json`. With no `voice.json`, the video has no audio stream.

Limits: one scene's audio lasts at most 120 seconds and its file is at most 100 MB. The limits of 60 scenes, 600 seconds and 1,000 camera segments count the audio's lengths.

## The speaker's face

When a scene was recorded with a camera, `render` can show the speaker in a corner of the video. `presenter.json` in the job folder says which scenes and where. The script editor writes it when you use a camera take, unless you ask for its sound only:

```json
{
  "format": "briefrender-presenter/1",
  "corner": "bottom_right",
  "size": "medium",
  "scenes": [
    {
      "scene_id": "scn_01",
      "file": "voice/takes/scn_01/take-1.mp4",
      "sha256": "<of the file>",
      "duration_ms": 4200,
      "width_px": 1280,
      "height_px": 720,
      "audio_sha256": "<of the sound of the same take>"
    }
  ]
}
```

- `corner` is `bottom_right`, `bottom_left`, `top_right` or `top_left`. `size` is `small`, `medium` or `large`: a square of 22, 30 or 38 % of the video's height, cut from the middle of the camera picture.
- The face keeps the captions' margin from the edges. The bottom corners are just above a caption of two lines, also when captions are not burned in, so that switching them does not move it. The camera moves of the slide do not move it either.
- A face is shown only while the scene's audio in `voice.json` is the sound recorded with it. With any other audio, or with `--no-voice`, the lips would not match: the scene is shown without the face, and a `Note:` line names it.
- Frame 0 of the scene shows picture 0 of the camera file, frame 1 picture 1, and so on. The last picture is held to the end of the scene. The file's own sound, if any, is not used.
- The file is an MP4 of H.264 video in `yuv420p` at a constant 30 pictures a second, at most 1280x720, with even sizes, and at most 100 MB. It holds as many pictures as `duration_ms` says, to within one. Its colours are read by the tags in the file, so it must have them: FFmpeg would read a file without tags by the SD rule, and the colours would come out a little wrong.
- `render-report.json` lists the scenes under `presenter.shown_scenes` and `presenter.left_out_scenes`.

When you use a take without a picture, or stop using a recording, the editor removes the scene's entry. It removes the file when no entry is left, unless you chose another corner or size than `bottom_right` and `medium`. It never writes over a `presenter.json` that it cannot read: it shows the problem, and using a take then changes only the sound. The editor writes `voice.json` first, so if it is stopped in between, a scene may lack its face, but no face is shown with other sound.

`render` refuses a `presenter.json` that is broken or names a scene that is not in the plan, and a camera file that is missing, changed, outside the folder, or not as described above. It looks before it writes, so an earlier video stays. Choose the take again, or delete `presenter.json` to show no faces. For a scene that is gone, remove its entry from `scenes` in `presenter.json`; the editor does that when you use any take. With `--no-voice` no face is shown, so the camera files are not looked at. `render` checks what the file says about itself, not each picture: if the file was already damaged when it was saved, the video may show a face that stands still or is out of step, or the export may stop with FFmpeg's own message. With no `presenter.json`, the video is exactly what it was.

Faces cost time and memory. A 60-second 1080p video of 6 scenes with a face in each took 52 s instead of 33 s on 4 cores, and FFmpeg used 0.8 GB instead of 0.6 GB. Each scene with a face adds about 30 MB, so 60 of them used 4.7 GB instead of 2.9 GB.

## When render refuses

`render` checks every entry before it writes anything. It refuses when the narration was edited, a scene has narration but no audio, an audio file changed or went missing, a path leads outside the folder (by name or by a link), or a length is unusable. Each refusal is one line that names the scene. Run `voice` again, or render with `--no-voice`.
