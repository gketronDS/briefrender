# Choosing a voice

| You want | Use | Cost |
| --- | --- | --- |
| Your own voice, or a speaker's | record in the [script editor](script-editor.md#record-your-voice), or `--driver files` with one recording for each scene | free |
| A quick draft on a Mac | `--driver say` | free |
| To test the timing only | `--driver silence` | free |
| A natural voice without recording | `--driver elevenlabs` | paid, see below |

You can mix your own recordings with ElevenLabs: record those scenes in the script editor, or put `voice/<scene id>.wav` (or `.m4a`, `.mp3`, `.aiff`) in the job folder for the scenes you speak yourself. Those scenes are never sent, and the command never replaces your files. If a scene's words have changed since you recorded it in the editor, the command refuses until you record it again or choose the take again there; see [Takes](voice.md#takes).

## ElevenLabs

**No real ElevenLabs reply has been tested yet.** The code follows the service's documentation as read on 26 December 2026 and is tested against a stand-in. Try your first paid run on a short plan.

You need an ElevenLabs account, its API key in the environment variable `ELEVENLABS_API_KEY`, and the id of a voice from your ElevenLabs voice library.

1. See what it would cost. This sends nothing and needs no key:

   ```
   npm run cli -- voice <folder> --driver elevenlabs --voice <voice id>
   ```

   It lists each scene to be sent with its number of characters, the most the run can cost, the price and the day it was looked up, and a digest.

2. To accept, repeat the command with `--confirm-cost <digest>`. If the narration, voice, model or price changed since, the digest no longer fits and nothing is sent. A digest also works only once: as soon as a run has sent something, the next one needs a new preview, even if the first got no answer.

### Price

| Model (`--model`) | Listed price per 1,000 characters |
| --- | --- |
| `eleven_multilingual_v2` (used when you name none) | $0.08 |
| `eleven_v3` | $0.08 |
| `eleven_flash_v2_5` | $0.04 |

These are the prices of elevenlabs.io/pricing/api on 26 December 2026, before tax. Your own plan may bill in another way. Briefrender cannot see your ElevenLabs bill, so it reports the listed price. The number that ElevenLabs may report with a reply is kept beside it in `voice-cost.json`. Other models are refused, because their price is not in `prices.ts`.

If you have set up tracking, a paid run also records this cost on your own Langfuse server, next to the planning costs and without any text; see [What a paid voice run cost](tracing-with-langfuse.md#what-a-paid-voice-run-cost).

### What is sent, and what is not

Sent to `api.elevenlabs.io`, one request for each scene: the text of the scene's narration, the voice id, the model id and the sound format, with your key. As with any request, the service also sees your network address.

Not sent: the slides, their pictures, the speaker notes, the facts and sources, the plan, file names and your recordings.

What ElevenLabs keeps is set by your agreement with it. Do not send narration that you may not share. The key is given to this command only; it is not printed or written to a file.

### When something goes wrong

- Scenes are sent one at a time, and each clip is saved in `voice/elevenlabs/` as soon as it arrives. The first problem stops the run. The next run shows and sends only what is missing.
- No request is ever repeated by itself. After a timeout or a broken connection a request may have been billed although no audio arrived. The run names that scene, and the next preview warns about it and says what sending it again could cost. Check your ElevenLabs usage before you confirm.
- After Ctrl-C nothing more is sent, and the reply already on its way is waited for up to 10 seconds.
- `voice-cost.json` records the latest run, with every request, and `voice-cost-history.jsonl` keeps one line for each run. Do not delete these files: they are how the command knows what was sent. Do not delete `voice/elevenlabs/` either: those clips would have to be paid for again.
- Nothing is sent unless ffprobe works. If it is stopped or breaks while a new clip is measured, the clip is kept and the run stops. Run the command again: the clip is not paid for twice.
- If `voice/elevenlabs/` cannot be written when a clip arrives, the clip is saved in the job folder itself as `paid-voice-<scene id>-….mp3`, and the run stops and says so. The next run finds it there.
- Only one ElevenLabs command at a time can work in a folder, previews included. It holds the file `voice.lock` until it ends, also after Ctrl-C. The script editor holds the same file for a moment while it changes which recording a scene uses. If the computer or the process was killed, the file stays. The next command then says so, and which of the two it was: make sure that no voice command is running there, delete `voice.lock`, and look at a new preview.
- A scene with more than 1,800 characters is refused before it is sent, because at an ordinary pace it would last longer than the 120 seconds a scene may have. That is an estimate: a slow voice can still make a shorter text last longer. Such a clip has been paid for but cannot be used, and the message says what you can do.

You may edit a clip in `voice/elevenlabs/`, for example to trim it, as long as you keep its name. It is then kept like a recording of your own: never sent for again and never replaced, and the preview names it. Its captions follow the word count, because the word times belong to the audio as it was. If you change the scene's narration, the new words are sent as a new request, and your edited file stays where it is.
