# Edit the script in a browser

The script editor is one page about one job folder. It plays the video and shows its scenes; for each one you can open its words, its slide with what the words cite, its audio, its fact check and its captions. You change the words there instead of writing an ops file by hand.

```
npm run cli -- script <folder> [--port <n>]
```

The folder must hold `deck.json` and `plan.json`; see [Plan a video](../README.md#plan-a-video-pipeline-step-2). The command prints an address, by default `http://127.0.0.1:4180/`. Open it in a browser on the same computer; the command never opens one. `--port 0` takes any free port. Press Ctrl-C in the terminal to end the editor. Work that has begun is finished first, a paid voice run sends nothing more, and a video file that is being made is stopped.

It costs nothing to open, edit, save and check. Only one button spends money, and it names the amount.

## The page

- **The header** has the name of the video, a line that says how the last thing went, "Download", "Check" and "Save".
- **The video** with its slider, "Play", the place and the length.
- **The tools** "Visual", "Narration" and "Captions" open one part of the selected scene in the inspector, at the right. "×", Escape or the same tool closes it.
- **The scenes**, one card each, with the title of its slide and the time at which it starts. A deck that you uploaded does not say which text is a slide's title: the page takes the first line of its first text.
- What the player has to say about the sound, and the result of the last check, stand below the scenes.

One scene is selected: its card has a dark line and a red dot. Press a card to select its scene; the video goes to its start. While the inspector is closed, the selection follows the video. While it is open the selection stays, so nothing changes under your hands, and the card of the scene in the picture says "On screen". Close the inspector and the selection is where the video is.

You can change several scenes before you save. Each card with changes says "Not saved", and Save saves them all. When something else changed the plan meanwhile, a card says "Changed elsewhere" where a save would replace those other words with yours.

In a narrow window, such as a phone's, the inspector is a sheet from below that leaves the picture in sight, and there is no side panel.

## The video

You can play the whole video, with its camera moves, captions and sound. No video file is made for this: the page draws every frame itself from the plan, the slides and the audio. So you can watch at once, also just after a save.

Press Play. "Previous scene" and "Next scene" jump to the start of a scene. The slider goes to any frame; with the keyboard, an arrow key moves it by one frame. When a scene is not loaded yet, it says "Loading…" and goes on by itself.

**What is the same as in the file that `render` makes** (without any option): every word, its place, the camera, the captions, and the frame on which each thing happens. Both use the same instructions and the same code to place them.

**What is not the same:**

- The two are not equal byte for byte. The browser smooths the edges of letters in its own way, and a video file loses a little detail when it is packed.
- The band behind the captions lets the slide's colour through a little here. In the video file the band is dark grey without that tint. You see it most on a colourful slide.
- A slide picture with see-through parts looks different: here they show the colour of the empty frame, and the video file shows the colour that the picture hides there. The slides that `decompose` makes should have no such parts. A logo with see-through parts is the same in both.
- The sound comes from your audio files directly. In the video it is packed again as AAC.
- The options of `render` do not show here: another size, a watermark, or no captions.

**It shows the saved words.** While you have text that is not saved, a note says so. After a save, a voice run or "Load the current plan", the player looks again. If the video is another one now, it pauses at the same place in the same scene. If it is the same, it plays on.

**A scene has no sound** in these cases, and the page says so:

- There is no audio yet, for this scene or for any.
- The scene's audio does not fit the words any more, or its file is missing or changed.
- `voice.json` itself cannot be read. Then no scene has sound.
- The browser cannot play a scene's file; Chrome, for example, cannot play `.aiff`. That scene is silent here, but the video does have its sound.

In the first three cases the scene has its planned length. The other scenes keep their sound, so you can watch while only some of them are recorded. `render` is stricter: once there is a `voice.json`, it refuses to make the video until every scene with words has audio that fits, or until you give it `--no-voice`. The page names the scenes and the reasons.

When a scene's file could not be fetched, that scene is silent too; Play asks for it again. When the browser does not start the sound at all, the video stops after a few seconds and says so, because the picture follows the sound.

When `render` would refuse the video for another reason, such as a slide that was changed, there is no picture but the same message that `render` gives. When the editor does not answer, the video you have stays, with a note that it may be out of date.

## What a scene shows

Under "Visual":

- **The slide.** For a deck, its picture. For a [brief](brief-to-deck.md), a drawing made of the same instructions and fonts as the video. It is the whole slide: without camera moves, captions or watermark.
- **Sources.** The evidence the words cite, and for a brief the facts behind it with their sources. An address is a link only when it starts with `http://` or `https://`.

Under "Narration":

- **The words**, in a text box, with the number of words and about how long they take to speak. Below that is the scene's length in the video, which the audio sets when there is audio that fits.
- **Audio.** "Matches the words" (a voice was given these words), "Silent" (silence, timed for these words), "Your recording" (the editor cannot hear what it says), "Out of date" (made for earlier words), "No audio", or "Cannot be used" with the reason. When there is a file, you can play it; it stops when you go to another scene or part.
- **Fact check.** What the check found for this scene, and what it did not compare.
- **"Make voice"**, for the whole video; see [below](#make-or-remake-voice).

Under "Captions": the lines that the player shows during the scene, with their times in the video, and what could not be shown as written. They are made from the saved words.

## Save

Save writes every changed scene in one edit: all of them, or none. It does what `edit --reassemble` does (see [Edit a plan](editing-a-plan.md)), so lengths and camera moves are worked out again and `edit`'s notes are shown.

The words keep their citations. The editor cannot tell whether a citation still backs what you wrote; look at the sources under "Visual". To change citations, use `edit`.

If `plan.json` was changed after the page read it, nothing is saved and your text stays on the page. "Load the current plan and keep my text" shows the new plan. Where the plan has other words for a scene you were changing, you see both; the next save replaces the plan's words with yours.

Text that is not saved exists only on the page. The browser asks before you leave with unsaved text. If the plan no longer has the scene you wrote for, your text stands at the top of the page. It cannot be saved: copy it, then remove it. Until then it counts as unsaved. If you are typing in that scene at the time, its text box stays where it is until you leave it.

## Check

Check runs the `check` command on the saved words and writes the result into `plan.json`. Like Save, it is refused when `plan.json` is not the plan on the page, or while another command changes it. It matches words and calls no model. **It does not verify numbers.** For a scene that cites evidence it does not compare the sentences at all; it only asks whether the facts of a table or chart are stated. Such a scene says "Not compared", also when the check as a whole passes. See [the fact check](fact-check.md).

## Make or remake voice

"Make voice" is under "Narration", but it is for the whole video, not only for the selected scene.

For ElevenLabs, give the voice id and the model.

1. "Show scenes and cost" sends nothing. It shows each scene that would be sent, its characters, the highest cost, and a warning for a scene that may have been billed before.
2. "Send … to ElevenLabs for at most $…" sends exactly that. It does nothing for the first 1.5 seconds, and only a press that both starts and ends after that sends. So a double tap, a long press begun too early or a key kept down cannot send; a press begun too early starts the time again. A tap that begins beside the button and ends on it, because the page moved meanwhile, does not send either, unless an earlier press on the button ended without a click. The button is off while the page has text that is not saved. Another voice, another model or a saved change takes the button away, and you start again at 1. A cost that arrives after you changed the voice or the model is not shown.

Only scenes without audio for these words, voice and model are sent. This runs the `voice` command, so its rules hold: an approval works once, one run at a time, every recording is kept, and `voice-cost.json` records what was sent. See [Give the video a voice](voice.md).

The key comes from the environment of the terminal, in `ELEVENLABS_API_KEY`. The page never sees it and never asks for it. Without a key you can still see the cost, but there is no button to send.

"Silence" and, on a Mac, "The voice of this Mac" are free. They replace the audio of **every** scene in `voice.json`, also ElevenLabs audio and your own recordings. The earlier files stay in the folder. To go back to ElevenLabs audio, choose the same voice and model again: what was paid for is found and not sent.

A run goes on when you close the page. Open the page again: the line in the header says whether it finished, and "Remake voice" shows the rest. The terminal shows it too.

## Download the video

"Download" opens "Download your video" in the inspector. It is for the whole video.

"Prepare MP4 download" runs the `render` command on the saved words: 1080p, captions in the picture, with sound when there is audio. It needs [FFmpeg](../README.md#render-a-video-pipeline-step-3a). Homebrew's plain `ffmpeg` has no `drawtext` filter; there you need `ffmpeg-full`, with its folder first on `PATH`. The page says so when something is missing.

While it runs you can read, play and type, and also close the page. Save, Check and the voice wait. "Stop" ends it, and so does Ctrl-C in the terminal; neither leaves half a file.

Then "Download MP4" gives the file, under the name of the video, and a link below it the captions as an SRT file.

- **When the words, the slides or the audio change**, the page says that the file is older than the page. You can still download it, or prepare it again. `render` takes the earlier file away when it starts, so download that one first if you want to keep it.
- **When some audio is missing or does not fit**, `render` refuses the video with sound. The page names the scenes and offers the video without any sound (`--no-voice`).
- **A file that you made with `render`** in a terminal is offered too, with the size and the captions it has.

Do not run `render` in a terminal while the page prepares the same video: neither knows of the other.

## Who can reach it

The editor answers only on this computer (`127.0.0.1`), and only under the exact address it printed. A change must come from the page itself, with a secret that is new for every run. Another website open in your browser can therefore neither read your script nor press a button. The page loads nothing from the internet, and the server hands out only the pictures, the audio and the fonts that the page shows, and the finished video with its captions.

It does not protect against other people who are logged in to the same computer: while the editor runs, they can open its address too. Do not use it on a shared machine, and do not pass its port on to a network.

## Limits

- At most 60 scenes, and 10,000 characters for each scene.
- Words only. Slides, the order of scenes, citations and camera moves are changed with `edit`.
- A scene whose id has a `/` in it is shown but cannot be edited here.
- The letters on a slide and in the player can differ from the video's by about a pixel, because the browser smooths them in its own way.
- The player has no volume, speed or full screen.
- The video file is always 1080p with captions. For another size, a watermark or no captions, use `render`.
- While the file is made, the page says how long it has been running, not how much is done.
- A video whose scenes last only a few frames can stop to load between them.

## For maintainers

The player is in `page/player/`. `player-view.ts` answers `/api/player` with the manifest, compiled by the function that `render` uses (`apps/cli/src/job-manifest.ts`), and with its digest, the one that `render-report.json` names. Where `render` refuses the voice, it asks that function for a manifest with the audio that does fit. In the page, `playback.ts` decides which frame is shown and which sound is started; `web-sound.ts`, `scene-media.ts` and `frame-painter.ts` are its hands. The clock of the sound decides the frame, never the number of pictures drawn. Only the present scene and the next one are kept decoded.

The browser runs `frame-at.ts`, `camera.ts` and `frame-pixels.ts` from `packages/render/src` itself. So a change there changes the video and the player together. None of these files may import zod or a module of Node; a test follows the imports of every file that is served. What is drawn on a frame is a list of layers in `frame-painter.ts`; FFmpeg's list is in `ffmpeg/lower.ts`. A new layer belongs in both.

The layout is in `page/layout.css`. `page/workbench.ts` joins the strip, the tools, the inspector and the scene blocks. `scene-selection.ts` alone decides which scene is selected, without the browser. The block of every scene stays on the page, and the ones that are not selected are hidden: that is where unsaved text lives. In the same way every part of the inspector stays on the page; the classes `for-visual`, `for-narration`, `for-captions`, `for-voice` and `for-download` say when it is shown. The page's title font is a file of the web app (`apps/web/client/fonts`), served for the `script` command too.

Whether the finished file is still current is decided by `manifest_sha256` in `render-report.json`: `video-file.ts` compiles the manifest again and compares. Times of files play no part.

The rest of the code is in `apps/script-editor`: `server.ts` joins the parts, `request-guard.ts` decides which requests are answered, `plan-actions.ts` and `voice-actions.ts` call the code of the `edit`, `check` and `voice` commands, `video-export.ts` runs `render`, `video-file.ts` reads and sends what it made, `page-sentences.ts` puts the sentences of those commands in the words of the page, and `page/` is what the browser runs. There is no build step. Node removes the types from `page/*.ts` when the server starts, with `stripTypeScriptTypes`, which Node still calls experimental; `page-files.ts` is the only place that uses it.

`npm run test:pipeline` tests the server and some parts of the page: which scene is selected (`page/scene-selection.ts`), start times, the captions of a scene, which presses of the send button count (`page/press-guard.ts`), how a changed plan is described (`page/plan-changes.ts`), and the player except for its sound, its loading and its buttons. The rest of the page has no automatic test. After a change in `page/`, open it and try:

- a press on a card, and playing across scenes, with the inspector open and closed; Escape;
- unsaved text in three scenes, saved together;
- a voice preview left with "Back to the narration" and opened again: a double tap must not send;
- saving, a conflict, a check and a voice preview;
- the send button with a double tap at phone width, a press begun before it turns on and held for 2 seconds, and Enter kept down;
- changing the voice id while the cost is on its way;
- the player with a brief and with a picture deck, with real sound: play to the end, jump while it plays, press Play and Pause quickly, hide the tab for a while, and compare a frame with the same frame of `video.mp4`;
- a save and a voice run while the player plays, and its buttons during the voice run;
- the player with audio for only some scenes, with `/api/player` blocked in the browser's tools, and with a clip blocked and then allowed again;
- a download from the button to the file, by mouse and by keyboard, left and opened again while it runs, stopped, and with typing meanwhile;
- the player at phone width, and with the keyboard alone;
- typing in a scene while another program removes a scene from `plan.json` during a voice run, and then a slow press on a card.
