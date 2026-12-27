# Edit the script in a browser

The script editor is one page about one job folder. It shows each scene with its slide, its words, what the words cite, its audio and its fact check. You change the words there instead of writing an ops file by hand.

```
npm run cli -- script <folder> [--port <n>]
```

The folder must hold `deck.json` and `plan.json`; see [Plan a video](../README.md#plan-a-video-pipeline-step-2). The command prints an address, by default `http://127.0.0.1:4180/`. Open it in a browser on the same computer; the command never opens one. `--port 0` takes any free port. Press Ctrl-C in the terminal to end the editor. Work that has begun is finished first, and a paid voice run sends nothing more. A recording that the page is still sending is not waited for; it stays on the page.

It costs nothing to open, edit, save and check. Only one button spends money, and it names the amount.

## What a scene shows

- **The slide.** For a deck, its picture. For a [brief](brief-to-deck.md), a drawing made of the same instructions and fonts as the video. It is the whole slide: without camera moves, captions or watermark.
- **The words**, in a text box, with the number of words and about how long they take to speak. Below that is the scene's length in the video, which the audio sets when there is audio that fits.
- **Audio.** "Matches the words" (a voice was given these words), "Silent" (silence, timed for these words), "Your recording" (the editor cannot hear what it says), "Out of date" (made for earlier words), "No audio", or "Cannot be used" with the reason. When there is a file, you can play it. The takes of the scene are listed there too; see [Record your voice](#record-your-voice).
- **Sources.** The evidence the words cite, and for a brief the facts behind it with their sources. An address is a link only when it starts with `http://` or `https://`.
- **Fact check.** What the check found for this scene, and what it did not compare.

## Save

Save writes every changed scene in one edit: all of them, or none. It does what `edit --reassemble` does (see [Edit a plan](editing-a-plan.md)), so lengths and camera moves are worked out again and `edit`'s notes are shown.

The words keep their citations. The editor cannot tell whether a citation still backs what you wrote; look at the sources next to the text. To change citations, use `edit`.

If `plan.json` was changed after the page read it, nothing is saved and your text stays on the page. "Load the current plan and keep my text" shows the new plan. Where the plan has other words for a scene you were changing, you see both; the next save replaces the plan's words with yours.

Text that is not saved exists only on the page. The browser asks before you leave with unsaved text. If the plan no longer has the scene you wrote for, your text stands at the top of the page. It cannot be saved: copy it, then remove it. Until then it counts as unsaved. If you are typing in that scene at the time, its text box stays where it is until you leave it.

## Check

Check runs the `check` command on the saved words and writes the result into `plan.json`. Like Save, it is refused when `plan.json` is not the plan on the page, or while another command changes it. It matches words and calls no model. **It does not verify numbers.** For a scene that cites evidence it does not compare the sentences at all; it only asks whether the facts of a table or chart are stated. Such a scene says "Not compared", also when the check as a whole passes. See [the fact check](fact-check.md).

## Make or remake voice

For ElevenLabs, give the voice id and the model.

1. "Show scenes and cost" sends nothing. It shows each scene that would be sent, its characters, the highest cost, and a warning for a scene that may have been billed before.
2. "Send … to ElevenLabs for at most $…" sends exactly that. It does nothing for the first 1.5 seconds, and only a press that both starts and ends after that sends. So a double tap, a long press begun too early or a key kept down cannot send; a press begun too early starts the time again. A tap that begins beside the button and ends on it, because the page moved meanwhile, does not send either, unless an earlier press on the button ended without a click. The button is off while the page has text that is not saved. Another voice, another model or a saved change takes the button away, and you start again at 1. A cost that arrives after you changed the voice or the model is not shown.

Only scenes without audio for these words, voice and model are sent. A scene with a recording is not sent. If the recording was made for earlier words, this button refuses and names the scene: record it again, press "Use this take although the words have changed", or press "Stop using my recording" to have it spoken. This runs the `voice` command, so its rules hold: an approval works once, one run at a time, every recording is kept, and `voice-cost.json` records what was sent. See [Give the video a voice](voice.md).

The key comes from the environment of the terminal, in `ELEVENLABS_API_KEY`. The page never sees it and never asks for it. Without a key you can still see the cost, but there is no button to send.

"Silence" and, on a Mac, "The voice of this Mac" are free. They replace the audio of **every** scene in `voice.json`, also ElevenLabs audio and your own recordings. The earlier files stay in the folder. To go back to a recording made here, press "Use this take" in the scene's Audio part. To go back to ElevenLabs audio, choose the same voice and model again: what was paid for is found and not sent.

A run goes on when you close the page. Open the page again to see how it ended; the terminal shows it too.

## Practise with the teleprompter

"Teleprompter" below the words of a scene opens them in large letters over the whole window. The line to read is near the top, close to the camera, between two arrows. "Start" counts down from 3; then the words move up at reading speed. The teleprompter shows what is in the text box, saved or not. While "Practise" is chosen it uses no microphone and records nothing. A scene without words has nothing to practise, so its button is off.

| Key | Button | What it does |
| --- | --- | --- |
| Space | Start, Pause, Go on | Starts, pauses, goes on. During the countdown it cancels. |
| ↑ and ↓ | + and − at the speed | 5 words a minute faster or slower, also while the words move |
| ← and → | Earlier, Later | The scene before or after; scenes without words are passed over |
| Esc | Close | Back to the page |

A button or slider that has the focus keeps the keys it uses itself: Space presses the button, and the arrows move the slider. After a click on a button with the mouse or a finger, the focus goes to the main button (Start, Pause, Go on), so Space then pauses or goes on and does not press the clicked button again.

- **Speed**: 60 to 260 words a minute. It begins at the pace the plan was made with. The pace is even: there is no longer stop at the end of a sentence. Your speed and one of five text sizes are remembered in this browser.
- **By hand**: scroll or drag the words, also while they move. They go on from where you leave them.
- **Time**: the clock counts from the end of the countdown, without the pauses. After the last word, or when you press "Done", you see how long you took and how long the scene is in the plan. If the words are not saved, the plan's length belongs to the saved ones, and the sentence says so. When a save or a voice run ends while the teleprompter is open, the new length counts from then on.
- **"Go on to the next scene by itself"** runs through the rest of the script, with a countdown and the name of the scene before each one. If you cancel the countdown, the result of the scene before stays on the screen.

Audio that is playing on the page is paused when the teleprompter opens. The teleprompter pauses by itself when you go to another tab. If your system is set to reduce motion, the words move line by line.

Words are counted by the spaces between them, as everywhere in the editor. For a language that is written without spaces the speed is therefore wrong.

## Record your voice

Choose "Record my voice" in the teleprompter. Only then does the browser ask for the microphone. When there is more than one, choose it from the list; the choice is remembered in this browser. A bar shows that sound arrives, and a sentence says so when none does. "Practise", or closing the teleprompter, turns the microphone off.

1. "Start" counts down, and the recording begins when the words begin to move. "Pause" also pauses the recording. Another speed, or moving the words by hand, does not.
2. After the last word the recording goes on, so that you can finish speaking. "Done" ends it, and then Space does too.
3. The take is saved and becomes the audio of the scene. You can listen to it, record again or go to the next scene. With "Go on to the next scene by itself", the next countdown begins only when the take is saved and used.

**Every take is kept**, in `voice/takes/`. The Audio part of the scene lists them: play one, or press "Use this take". For a take made for earlier words the button says so. "Stop using my recording" takes the recording off the scene, and the take stays. The file `voice/<scene id>.wav` is the used take; see [Takes](voice.md#takes).

**A take you did not end yourself is saved, but not used**: when you close the teleprompter or go to another scene in the middle, when the microphone is unplugged, or at the longest time. The scene keeps the audio it had, and "Use this take" is there. Less than half a second is not kept. When you go to another tab, the recording pauses.

**When a take cannot be saved**, the teleprompter stays open and says why. "Try again" sends it again, also after you have started the editor again on the same port. "Download the recording" gives you the file. "Throw it away" asks once more. If `plan.json` has changed, load the current plan first; text you have typed stays. If the plan then has other words for the scene, the take is saved as one for earlier words and is not used.

A recording belongs to the saved words, so save a changed scene before you record it.

Limits:

- A take lasts at most 118 seconds. From 100 seconds on you see how much time is left; at the end the take is saved.
- While you speak, the recording is only in the memory of the page. If the browser or the computer crashes, that take is lost. The browser asks before you leave the page with a take that is not saved.
- Nothing listens to what you say. The captions share out the time of the recording by the number of words, so with uneven pauses they can run ahead of your voice or behind it.
- It was tried in Chromium only, with a simulated microphone.

## Who can reach it

The editor answers only on this computer (`127.0.0.1`), and only under the exact address it printed. A change must come from the page itself, with a secret that is new for every run. Another website open in your browser can therefore neither read your script nor press a button. The page may ask for the microphone and for no other device, and recordings go only to this computer. It loads nothing from the internet, and the server hands out only the pictures, the audio and the fonts that the page shows.

It does not protect against other people who are logged in to the same computer: while the editor runs, they can open its address too. Do not use it on a shared machine, and do not pass its port on to a network.

## Limits

- At most 60 scenes, and 10,000 characters for each scene.
- Words only. Slides, the order of scenes, citations and camera moves are changed with `edit`.
- A scene whose id has a `/` in it is shown but cannot be edited here.
- The slide's letters can differ from the video's by a fraction of a pixel, because the browser smooths them in its own way.

## For maintainers

The code is in `apps/script-editor`: `server.ts` joins the parts, `request-guard.ts` decides which requests are answered, `plan-actions.ts` and `voice-actions.ts` call the code of the `edit`, `check` and `voice` commands, `take-actions.ts` saves and uses takes, `page-sentences.ts` puts the sentences of those commands in the words of the page, and `page/` is what the browser runs. There is no build step. Node removes the types from `page/*.ts` when the server starts, with `stripTypeScriptTypes`, which Node still calls experimental; `page-files.ts` is the only place that uses it.

`npm run test:pipeline` tests the server and a few small parts of the page: which presses of the send button count (`page/press-guard.ts`), how a changed plan is described (`page/plan-changes.ts`), and the arithmetic, the keys and the remembered settings of the teleprompter (`reading-pace.ts`, `reading-lines.ts`, `teleprompter-keys.ts` and `teleprompter-settings.ts` in `page/recording/`), and the states, the time and the sentences of a recording (`take-flow.ts`, `take-clock.ts` and `take-sentences.ts` there). The rest of the page has no automatic test. After a change in `page/`, open it and try:

- saving, a conflict, a check and a voice preview;
- the send button with a double tap at phone width, a press begun before it turns on and held for 2 seconds, and Enter kept down;
- changing the voice id while the cost is on its way;
- typing in a scene while another program removes a scene from `plan.json` during a voice run;
- the teleprompter with keys only and with clicks only: start, pause, another speed while the words move, "Done", the end, the next scene by itself, and Esc, after which the focus is on the button that opened it;
- moving the words with a wheel, a mouse and a finger while they move, and a finger that rests on them: they wait, and go on from there;
- the teleprompter at 360 px and 1440 px width, light and dark, with a phone on its side, and with reduced motion;
- opening the teleprompter during a save or a voice run: its buttons stay on, and its clock shows the new length afterwards;
- a click on “+” or “Throw it away”, then Space: the first pauses, the second throws nothing away;
- in Safari: a click on a button of the teleprompter, then Space and the arrows;
- recording with a pause and past the last word, then the length of the file in `voice/takes/`;
- a run through three scenes, Esc in the middle of a take, and a microphone that is unplugged or not allowed;
- ending the editor during a take, then "Try again" before and after it was started again.

`main.ts` turns the buttons of the page off while work is going on, except those in `BUTTONS_LEFT_ALONE`. The buttons of every `<dialog>` are among them, so a dialog must turn its own buttons on and off. `makeTeleprompter` in `page/recording/teleprompter.ts` tells a listener when the words start, pause, go on and end, when the plan changes and when the dialog closes. Its `slot` is a place for more controls and messages, and a guard can hold back the start, the going on and the closing. `record-takes.ts` uses these for the recorder; `voice-recorder.ts` is the one place that asks for a stream and chooses the format.
