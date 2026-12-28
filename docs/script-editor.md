# Edit the script in a browser

The script editor is one page about one job folder. It plays the video and shows its scenes; for each one you can open its words, its slide with what the words cite, its audio, its fact check and its captions. You change the words there instead of writing an ops file by hand.

```
npm run cli -- script <folder> [--port <n>]
```

The folder must hold `deck.json` and `plan.json`; see [Plan a video](../README.md#plan-a-video-pipeline-step-2). The command prints an address, by default `http://127.0.0.1:4180/`. Open it in a browser on the same computer; the command never opens one. `--port 0` takes any free port. Press Ctrl-C in the terminal to end the editor. Work that has begun is finished first, a paid voice run sends nothing more, and a video file that is being made is stopped. A recording that the page is still sending is not waited for; it stays on the page.

It costs nothing to open, edit, save and check. Only one button spends money, and it names the amount.

## The page

- **The header** has the name of the video, a line that says how the last thing went, "Download", "Check" and "Save".
- **The video** with its slider, "Play", the place and the length.
- **The tools** "Visual", "Narration" and "Captions" open one part of the selected scene in the inspector, at the right. "×", Escape or the same tool closes it.
- **The scenes**, one card each, with the title of its slide and the time at which it starts. A deck that you uploaded does not say which text is a slide's title: the page takes the first line of its first text.
- What the player has to say about the sound and the face, and the result of the last check, stand below the scenes.

One scene is selected: its card has a dark line and a red dot. Press a card to select its scene; the video goes to its start. While the inspector is closed, the selection follows the video. While it is open the selection stays, so nothing changes under your hands, and the card of the scene in the picture says "On screen". Close the inspector and the selection is where the video is.

You can change several scenes before you save. Each card with changes says "Not saved", and Save saves them all. When something else changed the plan meanwhile, a card says "Changed elsewhere" where a save would replace those other words with yours.

In a narrow window, such as a phone's, the inspector is a sheet from below that leaves the picture in sight, and there is no side panel.

## The video

You can play the whole video, with its camera moves, captions, sound and, where the video has it, [the speaker's face](voice.md#the-speakers-face). No video file is made for this: the page draws every frame itself from the plan, the slides and the audio. So you can watch at once, also just after a save.

Press Play. "Previous scene" and "Next scene" jump to the start of a scene. The slider goes to any frame; with the keyboard, an arrow key moves it by one frame. When a scene is not loaded yet, it says "Loading…" and goes on by itself.

**What is the same as in the file that `render` makes** (without any option): every word, its place, the camera, the captions, and the frame on which each thing happens. Both use the same instructions and the same code to place them.

The speaker's face too is in the same place and shows the same camera picture on each frame when the video stands still. While it plays, the face follows the sound and can be one picture early or late, for a moment after a jump or on a busy computer a little more. When you move the slider, the new slide can be there up to a second before its face.

**What is not the same:**

- The two are not equal byte for byte. The browser smooths the edges of letters in its own way, and a video file loses a little detail when it is packed.
- The band behind the captions lets the slide's colour through a little here. In the video file the band is dark grey without that tint. You see it most on a colourful slide.
- A slide picture with see-through parts looks different: here they show the colour of the empty frame, and the video file shows the colour that the picture hides there. The slides that `decompose` makes should have no such parts. A logo with see-through parts is the same in both.
- The sound comes from your audio files directly. In the video it is packed again as AAC.
- The speaker's face is made smaller in another way, so its fine lines are a little softer or sharper. Its colours differ by a few levels when the camera file is tagged with another colour rule than the video's, and visibly when it has no tags. If the file says that its picture is to be turned, the browser turns it, and `render` does not.
- The options of `render` do not show here: another size, a watermark, or no captions.

**It shows the saved words.** While you have text that is not saved, a note says so. After a save, a voice run, a recording, another take, another corner or size of your face, or "Load the current plan", the player looks again. If the video is another one now, it pauses at the same place in the same scene. If it is the same, it plays on.

**A scene has no sound** in these cases, and the page says so:

- There is no audio yet, for this scene or for any.
- The scene's audio does not fit the words any more, or its file is missing or changed.
- `voice.json` itself cannot be read. Then no scene has sound.
- The browser cannot play a scene's file; Chrome, for example, cannot play `.aiff`. That scene is silent here, but the video does have its sound.

In the first three cases the scene has its planned length. The other scenes keep their sound, so you can watch while only some of them are recorded. `render` is stricter: once there is a `voice.json`, it refuses to make the video until every scene with words has audio that fits, or until you give it `--no-voice`. The page names the scenes and the reasons.

**A scene has no face** although it was recorded with a camera in these cases, and the page says so:

- Its audio is not the sound recorded with the camera, so the lips would not match. The video has no face there either.
- The camera file could not be loaded, or its picture has not come for 5 seconds. Play asks for it again.
- The browser cannot play the file. The video does have the face.

When the plan no longer has a scene that was recorded with a camera, the player leaves that face out and says so, but `render` refuses until its entry is gone from `presenter.json`. The editor removes such entries when you use any take, or press "Save corner and size".

When a scene's file could not be fetched, that scene is silent too; Play asks for it again. When the browser does not start the sound at all, the video stops after a few seconds and says so, because the picture follows the sound.

When `render` would refuse the video for another reason, such as a slide or a camera file that was changed, there is no picture but the same message that `render` gives. One case the player does not notice: a camera file that was made anew by hand, with its new `sha256` in `presenter.json`, but not with 30 pictures a second. Only `render` looks into the file. When the editor does not answer, the video you have stays, with a note that it may be out of date.

## What a scene shows

Under "Visual":

- **The slide.** For a deck, its picture. For a [brief](brief-to-deck.md), a drawing made of the same instructions and fonts as the video. It is the whole slide: without camera moves, captions or watermark.
- **Sources.** The evidence the words cite, and for a brief the facts behind it with their sources. An address is a link only when it starts with `http://` or `https://`.

Under "Narration":

- **The words**, in a text box, with the number of words and about how long they take to speak. Below that is the scene's length in the video, which the audio sets when there is audio that fits.
- **Audio.** "Matches the words" (a voice was given these words), "Silent" (silence, timed for these words), "Your recording" (the editor cannot hear what it says), "Out of date" (made for earlier words), "No audio", or "Cannot be used" with the reason. When there is a file, you can play it; it stops when you go to another scene or part. The takes of the scene are listed there too; see [Record your voice](#record-your-voice).
- **"Teleprompter"**, to practise the words or to record them; see [below](#practise-with-the-teleprompter).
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

Only scenes without audio for these words, voice and model are sent. A scene with a recording is not sent. If the recording was made for earlier words, this button refuses and names the scene: record it again, press "Use this take although the words have changed", or press "Stop using my recording" to have it spoken. This runs the `voice` command, so its rules hold: an approval works once, one run at a time, every recording is kept, and `voice-cost.json` records what was sent. See [Give the video a voice](voice.md).

The key comes from the environment of the terminal, in `ELEVENLABS_API_KEY`. The page never sees it and never asks for it. Without a key you can still see the cost, but there is no button to send.

"Silence" and, on a Mac, "The voice of this Mac" are free. They replace the audio of **every** scene in `voice.json`, also ElevenLabs audio and your own recordings. The earlier files stay in the folder. To go back to a recording made here, press "Use this take" under "Narration". To go back to ElevenLabs audio, choose the same voice and model again: what was paid for is found and not sent.

A run goes on when you close the page. Open the page again: the line in the header says whether it finished, and "Remake voice" shows the rest. The terminal shows it too.

## Practise with the teleprompter

"Teleprompter", under "Narration" below the words of a scene, opens them in large letters over the whole window. The line to read is near the top, close to the camera, between two arrows. "Start" counts down from 3; then the words move up at reading speed. The teleprompter shows what is in the text box, saved or not. While "Practise" is chosen it uses no microphone and records nothing. A scene without words has nothing to practise, so its button is off.

| Key | Button | What it does |
| --- | --- | --- |
| Space | Start, Pause, Go on | Starts, pauses, goes on. During the countdown it cancels. |
| ↑ and ↓ | + and − at the speed | 5 words a minute faster or slower, also while the words move |
| ← and → | Earlier, Later | The scene before or after; scenes without words are passed over |
| Esc | Close | Back to the page, which then shows the scene you read last |

A button or slider that has the focus keeps the keys it uses itself: Space presses the button, and the arrows move the slider. After a click on a button with the mouse or a finger, the focus goes to the main button (Start, Pause, Go on), so Space then pauses or goes on and does not press the clicked button again.

- **Speed**: 60 to 260 words a minute. It begins at the pace the plan was made with. The pace is even: there is no longer stop at the end of a sentence. Your speed and one of five text sizes are remembered in this browser.
- **By hand**: scroll or drag the words, also while they move. They go on from where you leave them.
- **Time**: the clock counts from the end of the countdown, without the pauses. After the last word, or when you press "Done", you see how long you took and how long the scene is in the plan. If the words are not saved, the plan's length belongs to the saved ones, and the sentence says so. When a save or a voice run ends while the teleprompter is open, the new length counts from then on.
- **"Go on to the next scene by itself"** runs through the rest of the script, with a countdown and the name of the scene before each one. If you cancel the countdown, the result of the scene before stays on the screen.

Audio that is playing on the page, and the video, are paused when the teleprompter opens. The teleprompter pauses by itself when you go to another tab. If your system is set to reduce motion, the words move line by line.

Words are counted by the spaces between them, as everywhere in the editor. For a language that is written without spaces the speed is therefore wrong.

## Record your voice

Choose "Record my voice" in the teleprompter. Only then does the browser ask for the microphone. When there is more than one, choose it from the list; the choice is remembered in this browser. When that one cannot be opened, for example because another program uses it, the page says so and the list is there to choose another. A bar shows that sound arrives, and a sentence says so when none does. "Practise", or closing the teleprompter, turns the microphone off. When you close it while a take is being saved, the microphone goes off at once, and the teleprompter closes when the take is saved.

1. "Start" counts down, and the recording begins 0.3 seconds before the words begin to move, in case you speak a little early. "Pause" also pauses the recording. Another speed, or moving the words by hand, does not.
2. After the last word the recording goes on, so that you can finish speaking. "Done" ends it, and then Space does too. It goes on for a quarter of a second after that, so that the last syllable is not cut off. The clock and "You took" count neither of these two moments.
3. The take is saved and becomes the audio of the scene. You can listen to it, record again or go to the next scene. With "Go on to the next scene by itself", the next countdown begins only when the take is saved and used.

**Every take is kept**, in `voice/takes/`. They are listed under "Narration", with the scene's audio: play one, or press "Use this take". For a take made for earlier words the button says so. "Stop using my recording" takes the recording off the scene, and the take stays. The button is also there when the scene has other audio now, such as silence, but the next voice run would take your recording again. The file `voice/<scene id>.wav` is the used take; see [Takes](voice.md#takes).

**A take you did not end yourself is saved, but not used**: when you close the teleprompter or go to another scene in the middle, when the microphone is unplugged, or at the longest time. The same goes for a take in which no sound, or hardly any, arrived, and for one that the browser did not finish. "Go on to the next scene by itself" stops there. The scene keeps the audio it had, and "Use this take" is there. Less than half a second is not kept. When you go to another tab, the recording pauses.

**When a take cannot be saved**, the teleprompter stays open and says why. "Try again" sends it again. If you have ended the editor meanwhile, start it again on the same port, and do not reload the page. An editor that now has another job folder, also a copy of the first, saves nothing. "Download the recording" gives you the file; it is also there when the editor takes longer than ten seconds to answer. When the plan no longer has the scene, only the download is left. "Throw it away" asks once more. If `plan.json` has changed, load the current plan first; text you have typed stays. If the plan then has other words for the scene, the take is saved as one for earlier words and is not used.

A recording belongs to the saved words, so save a changed scene before you record it.

Limits:

- A take lasts at most 118 seconds, with the short moments before the words and after the end. From 100 seconds on you see how much time is left; at the end the take is saved.
- While you speak, the recording is only in the memory of the page. If the browser or the computer crashes, that take is lost. The browser asks before you leave the page with a take that is not saved.
- Nothing listens to what you say. The captions share out the time of the recording by the number of words, so with uneven pauses they can run ahead of your voice or behind it.
- The browser is asked to leave out echo cancellation and noise suppression, which are made for calls and can dull a voice, and to keep the level even by itself. A noisy room is therefore heard.
- It was tried in Chromium only, with a simulated microphone. No real microphone has been tried, so listen to your first take before you record the rest.

## Record your voice and face

Choose "Record my voice and face" in the teleprompter. Only then does the browser ask for the camera, together with the microphone. When there is more than one camera, choose it from the list; the choice is remembered in this browser. Everything said above about recording your voice holds here too.

- **What you see**: a small square beside the line you read, so that your eyes stay near the camera. It is the part of the picture that the video will show, cut from the middle. On the screen it is turned around like a mirror; the recording is not.
- **Turning the camera off**: "Practise", "Record my voice" and closing the teleprompter do that. It stays on from one scene to the next, as the microphone does, so that you can record scene after scene. When you close the teleprompter during a take or while one is being saved, both go off at once, although it stays open until the take is saved. If the take cannot be saved, they stay off.
- **When the camera cannot be used**, a sentence says how to go on. "Record my voice" works without it. When a camera or a microphone is connected but does not start, for example because another program is using it, choose another one from its list; the page never takes another by itself. When the camera stops in the middle of a take, the take ends; it is saved, but not used.
- **Saving takes longer.** The editor makes a video file of your take. That took about 16 seconds for a take of two minutes on a computer with 4 cores, and can take longer than half a minute. A bar moves until it is done. After ten seconds you can also download the recording; that is no sign of a problem.

The take is used at once, with your face. Under "Narration", in the list of takes, it is marked "with your face". Press Play there to hear and see it. "Use voice only" takes the face out of the video and keeps the sound; "Use with my face" puts it back. The scene also says whether the video shows your face, and why not. With another sound, such as silence or a made voice, the lips would not match, so the face is left out until you use its take again.

**"Your face in the video"** is under "Narration" too, below the parts of the scene, as soon as there is a take with a face. Choose a corner and a size there, for all scenes together, and press "Save corner and size". In a bottom corner the face stands above the captions. The choice is kept in `presenter.json`; see [Give the video a voice](voice.md).

- A take with a face needs up to 40 MB more for each minute.
- The browser is asked for 1280x720 pixels and 30 pictures a second, but a camera may give less.
- It was tried in Chromium only, with a simulated camera. No real camera has been tried, so look at your first take, and at a video made with it, before you record the rest.

## Download the video

"Download" opens "Download your video" in the inspector. It is for the whole video.

"Prepare MP4 download" runs the `render` command on the saved words: 1080p, captions in the picture, with sound when there is audio. It needs [FFmpeg](../README.md#render-a-video-pipeline-step-3a). Homebrew's plain `ffmpeg` has no `drawtext` filter; there you need `ffmpeg@6`, with its folder first on `PATH`. The page says so when something is missing.

While it runs you can read, play and type, and also close the page. Save, Check and the voice wait. "Stop" ends it, and so does Ctrl-C in the terminal; neither leaves half a file.

Then "Download MP4" gives the file, under the name of the video, and a link below it the captions as an SRT file.

- **When the words, the slides, the audio or your face in the video change**, the page says that the file is older than the page. You can still download it, or prepare it again. `render` takes the earlier file away when it starts, so download that one first if you want to keep it.
- **When some audio is missing or does not fit**, `render` refuses the video with sound. The page names the scenes and offers the video without any sound (`--no-voice`). Such a video shows no face either.
- **Your recordings** are in the video: the take that each scene uses. A scene that shows your face shows it in the file too. Another take in use, or another corner for your face, makes the file older than the page. While the file is being made no recording can be saved; a take that you have just spoken waits in the teleprompter, for "Try again".
- **A file that you made with `render`** in a terminal is offered too, with the size and the captions it has.

Do not run `render` in a terminal while the page prepares the same video: neither knows of the other.

## Who can reach it

The editor answers only on this computer (`127.0.0.1`), and only under the exact address it printed. A change must come from the page itself, with a secret that is new for every run. Another website open in your browser can therefore neither read your script nor press a button. The page may ask for the microphone and the camera and for no other device, and recordings go only to this computer. It loads nothing from the internet, and the server hands out only the pictures, the audio, the camera files and the fonts that the page shows, and the finished video with its captions.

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

The speaker's face comes from a `<video>` element that is not in the page (`face-video.ts`). `face-follower.ts` keeps it at the place of the sound: standing still it jumps to the exact picture, and while the sound plays it runs beside it, a little faster or slower when the two drift apart. Each picture is copied together with its number, and only the copy is drawn, so the player always knows which picture is on the canvas.

The browser runs `frame-at.ts`, `camera.ts` and `frame-pixels.ts` from `packages/render/src` itself. So a change there changes the video and the player together. None of these files may import zod or a module of Node; a test follows the imports of every file that is served. What is drawn on a frame is a list of layers in `frame-painter.ts`; FFmpeg's list is in `ffmpeg/lower.ts`. A new layer belongs in both.

The layout is in `page/layout.css`. `page/workbench.ts` joins the strip, the tools, the inspector and the scene blocks. `scene-selection.ts` alone decides which scene is selected, without the browser. The block of every scene stays on the page, and the ones that are not selected are hidden: that is where unsaved text lives. In the same way every part of the inspector stays on the page; the classes `for-visual`, `for-narration`, `for-captions`, `for-voice` and `for-download` say when it is shown. The page's title font is a file of the web app (`apps/web/client/fonts`), served for the `script` command too.

Whether the finished file is still current is decided by `manifest_sha256` in `render-report.json`: `video-file.ts` compiles the manifest again and compares. Times of files play no part.

The rest of the code is in `apps/script-editor`: `server.ts` joins the parts, `request-guard.ts` decides which requests are answered, `job-id.ts` tells a page of one job folder from a page of another, `plan-actions.ts` and `voice-actions.ts` call the code of the `edit`, `check` and `voice` commands, `take-actions.ts` saves and uses takes, `video-export.ts` runs `render`, `video-file.ts` reads and sends what it made, `page-sentences.ts` puts the sentences of those commands in the words of the page, and `page/` is what the browser runs. There is no build step. Node removes the types from `page/*.ts` when the server starts, with `stripTypeScriptTypes`, which Node still calls experimental; `page-files.ts` is the only place that uses it.

`npm run test:pipeline` tests the server and some parts of the page: which scene is selected (`page/scene-selection.ts`), start times, the captions of a scene, which presses of the send button count (`page/press-guard.ts`), how a changed plan is described (`page/plan-changes.ts`), the arithmetic, the keys and the remembered settings of the teleprompter (`reading-pace.ts`, `reading-lines.ts`, `teleprompter-keys.ts` and `teleprompter-settings.ts` in `page/recording/`), the states, the time and the sentences of a recording (`take-flow.ts`, `take-clock.ts`, `take-saver.ts` and `take-sentences.ts` there), what a face adds to them (`recording-formats.ts`, `remembered-devices.ts`, `face-look.ts` and `face-sentences.ts` there), and the player except for its sound, its `<video>` elements, its loading and its buttons. The rest of the page has no automatic test. After a change in `page/`, open it and try:

- a press on a card, and playing across scenes, with the inspector open and closed; Escape;
- unsaved text in three scenes, saved together;
- a voice preview left with "Back to the narration" and opened again: a double tap must not send;
- saving, a conflict, a check and a voice preview;
- the send button with a double tap at phone width, a press begun before it turns on and held for 2 seconds, and Enter kept down;
- changing the voice id while the cost is on its way;
- the player with a brief and with a picture deck, with real sound: play to the end, jump while it plays, press Play and Pause quickly, hide the tab for a while, and compare a frame with the same frame of `video.mp4`;
- a save and a voice run while the player plays, and its buttons during the voice run;
- the player with audio for only some scenes, with `/api/player` blocked in the browser's tools, and with a clip or a camera file blocked and then allowed again;
- the player with faces in some scenes: play across scene changes, drag the slider fast, and compare a paused frame with the same frame of `video.mp4`;
- a download from the button to the file, by mouse and by keyboard, left and opened again while it runs, stopped, and with typing meanwhile;
- the player at phone width, and with the keyboard alone;
- typing in a scene while another program removes a scene from `plan.json` during a voice run, and then a slow press on a card;
- the teleprompter with keys only and with clicks only: start, pause, another speed while the words move, "Done", the end, the next scene by itself, and Esc, after which the page shows the scene that was read last, with the focus on its “Teleprompter” button;
- moving the words with a wheel, a mouse and a finger while they move, and a finger that rests on them: they wait, and go on from there;
- the teleprompter at 360 px and 1440 px width, with a phone on its side, and with reduced motion;
- opening the teleprompter during a save or a voice run: its buttons stay on, and its clock shows the new length afterwards;
- a click on “+” or “Throw it away”, then Space: the first pauses, the second throws nothing away;
- in Safari: a click on a button of the teleprompter, then Space and the arrows;
- recording with a pause and past the last word, then the length of the file in `voice/takes/`;
- a run through three scenes, Esc in the middle of a take, and a microphone that is unplugged, not allowed, or remembered but held by another program;
- the video playing while the teleprompter is opened: it is silent at once, and no key of the teleprompter starts it;
- recording with a camera: the picture never covers the words, also at 360 px width and with a phone on its side, and the light of the camera goes off with "Record my voice", "Practise" and Esc;
- closing the teleprompter while `/api/take` is held back in the browser's tools: camera and microphone go off at once, also when the save then fails;
- a camera that is not allowed, in use by another program, or unplugged during a take;
- a take with a face used with it and for its voice only, and then the video that `render` makes;
- ending the editor during a take, then "Try again" before and after it was started again.

`main.ts` turns the buttons of the page off while work is going on, except those in `BUTTONS_LEFT_ALONE`. The buttons of every `<dialog>` are among them, so a dialog must turn its own buttons on and off. `makeTeleprompter` in `page/recording/teleprompter.ts` tells a listener when the words start, pause, go on and end, when the plan changes and when the dialog closes. Its `slot` is a place for more controls and messages, and a guard can hold back the start, the going on and the closing. `record-takes.ts` uses these for the recorder; `voice-recorder.ts` is the one place that asks for a stream; sound and picture come from one request and go into one recorder, so they have one clock. `recording-formats.ts` says which formats are tried, and why in that order.
