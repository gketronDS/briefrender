# Update one changed fact

A number in your video is out of date: 318 tests are now 324. Correct the brief and run `update`. It changes the slides and scenes that the change reaches and leaves the rest as it is, with every edit you made by hand.

```
npm run cli -- update <folder> --brief <brief.json> [--words <file.json>] [--apply <digest>]
```

`<folder>` is the job folder that `brief` and `plan` made, and `<brief.json>` is the corrected brief. No model is asked, nothing is sent anywhere and it costs nothing.

## Example

**1. Look.** Without `--apply` nothing is written.

```
npm run cli -- update my-job --brief corrected.json
```

```
Facts: 1 changed, 0 new, 0 gone, 7 the same
  f_tests was "The checkout tests pass on the merged code." (318)
  f_tests is  "The checkout tests pass on the merged code." (324)
Slides: 1 part changed
  Slide 5, point 1 was "All 318 checkout tests pass on the merged code"
  Slide 5, point 1 is  "All 324 checkout tests pass on the merged code"
Scenes: 1 of 5 reached by the change
  scn_05 said      "The slide shows All 318 checkout tests pass on the merged code. ..."
  scn_05 would say "The slide shows All 324 checkout tests pass on the merged code. ..."
4 of 5 scenes look exactly as before; their drawings, camera and captions were compared.
Nothing was changed yet. Read the new words above, because code cannot tell whether they are true.
To make exactly this update, repeat the command with: --apply 13b44387...
```

**2. Apply exactly that.** Repeat the command with the digest. It is made from the old files and the new ones, so if the brief, a picture, the words, `deck.json` or `plan.json` changed after the preview, nothing is written.

**3. Make the voice and the video again.** `voice` keeps the audio of every scene whose words are the same and makes only the others. `render` refuses the old voice until you do.

```
npm run cli -- voice my-job --driver say
npm run cli -- render my-job
```

If you recorded scenes yourself, do not run `voice --driver say`: it would replace the audio of all of them. Open the [script editor](script-editor.md#record-your-voice), record only the changed scene again, and then run `render`. If you recorded it with your face, the face of that scene comes back with the new take. The other scenes keep their sound and your face, and the old take is kept too.

`render` writes the whole video file again. It runs on your computer and costs nothing.

## When it asks you for words

The command writes new words only when there is one clear place for the change: the scene says the old number or phrase once, in a sentence it can recognise. Otherwise it changes nothing, exits with 1 and prints the words that need you:

```
{
  "scn_03": "Lookup went from 480 to 95 milliseconds."
}
```

Save this as a file, correct each text and add `--words <file>`. Leave a text as it is if it is still true. Only scenes the change reaches may be in the file.

A scene is reached when its slide shows the changed part, or when it cites it. Its words are changed only if they cite that part, repeat an old value, or cite nothing at all. Otherwise they stay, and the preview prints them for you to check: "five times faster" can become false without naming a number.

A new picture on a slide with [code beside the app](code-beside-the-app.md) counts as a change, also when the brief is the same and only the PNG file is another one. The preview names it, and asks for words when only the picture changed.

## What stays

- Every scene that is not reached, word for word, and its audio.
- Texts you changed by hand in `deck.json`. If the new brief changes the same text, or the language of code you edited, the command refuses instead of choosing.
- Boxes you moved. If a new text would have moved one too, it stays where you put it and the preview says so, because the two may now overlap.
- A length or camera moves you gave a scene, even when its words change. The planner's own are worked out again.

The facts behind a slide always come from the brief, and so does the file name above code beside a picture. If they are not the same ones as before, the preview lists both.

A finished fact check is removed from the plan, because it was about the old words. Run `check` again.

The files as they were are kept as `deck.previous.json` and `plan.previous.json`. There is one backup of each. To go back, copy both over `deck.json` and `plan.json`, never only one. Whatever you changed after the update is then gone.

If the computer stopped in the middle of an update, a command may say that `plan.json` and `deck.json` are not from the same deck. Then copy only `deck.previous.json` over `deck.json`, and run the update again. **Do not run `plan`**, even if the message suggests it: it writes a new plan over the words you have.

## When it refuses

Nothing is changed, the reason is printed and the exit code is 1:

- The new brief has other slides or another number of points. An update changes what a slide says, not which slides there are. Start again with `brief` and `plan`.
- A fact's value changed, but a slide that cites it shows the old value and not the new one. ("324, up from 318" is fine.) Correct the slide in the brief too.
- The video was made from a PowerPoint deck.
- Another command is changing the folder.

The exit code is 0 after a preview or an update, and 2 for bad usage.

## What it cannot see

"Perhaps out of date" lists every slide text and narration that still says an old value, or whose facts changed while its words did not. The command cannot know whether each is wrong, so it changes nothing there: read those lines.

It finds numbers written as digits, and words that stood on the slide. It does not find a number written another way ("three hundred and eighteen") or a conclusion drawn from it ("twice as fast") in a scene about another slide. After an important correction, read the whole script once.
