# Choosing a voice

| You want | Use | Cost |
| --- | --- | --- |
| Your own voice, or a speaker's | `--driver files`, with one recording for each scene | free |
| A quick draft on a Mac | `--driver say` | free |
| To test the timing only | `--driver silence` | free |
| A natural voice without recording | `--driver elevenlabs` | paid, see below |

You can mix your own recordings with ElevenLabs: put `voice/<scene id>.wav` (or `.m4a`, `.mp3`, `.aiff`) in the job folder for the scenes you speak yourself. Those scenes are never sent, and your files are never replaced.

## ElevenLabs

**No real ElevenLabs reply has been tested yet.** The code follows the service's documentation as read on 26 December 2026 and is tested against a stand-in. Try your first paid run on a short plan.

You need an ElevenLabs account, its API key in the environment variable `ELEVENLABS_API_KEY`, and the id of a voice from your ElevenLabs voice library.

1. See what it would cost. This sends nothing and needs no key:

   ```
   npm run cli -- voice <folder> --driver elevenlabs --voice <voice id>
   ```

   It lists each scene to be sent with its number of characters, the most the run can cost, the price and the day it was looked up, and a digest.

2. To accept, repeat the command with `--confirm-cost <digest>`. If the narration, voice, model or price changed since, the digest no longer fits and nothing is sent.

### Price

| Model (`--model`) | Listed price per 1,000 characters |
| --- | --- |
| `eleven_multilingual_v2` (used when you name none) | $0.08 |
| `eleven_v3` | $0.08 |
| `eleven_flash_v2_5` | $0.04 |

These are the prices of elevenlabs.io/pricing/api on 26 December 2026, before tax. Your own plan may bill in another way. Briefrender cannot see your ElevenLabs bill, so it reports the listed price. Other models are refused, because their price is not in `prices.ts`.

### What is sent, and what is not

Sent to `api.elevenlabs.io`, one request for each scene: the text of the scene's narration, the voice id, the model id and the sound format, with your key. As with any request, the service also sees your network address.

Not sent: the slides, their pictures, the speaker notes, the facts and sources, the plan, file names and your recordings.

What ElevenLabs keeps is set by your agreement with it. Do not send narration that you may not share. The key is given to this command only; it is not printed or written to a file.

### When something goes wrong

- Scenes are sent one at a time, and each clip is saved in `voice/elevenlabs/` as soon as it arrives. The first problem stops the run. The next run shows and sends only what is missing.
- No request is ever repeated by itself. After a timeout or a broken connection a request may have been billed although no audio arrived. The run names that scene; check your ElevenLabs usage before you run it again.
- After Ctrl-C nothing more is sent, and the reply already on its way is waited for up to 10 seconds.
- `voice-cost.json` records the latest run, with every request, and `voice-cost-history.jsonl` keeps one line for each run. Do not delete `voice/elevenlabs/`: those clips would have to be paid for again.
- A scene with more than 1,800 characters is refused before it is sent, because it would last longer than the 120 seconds a scene may have.
