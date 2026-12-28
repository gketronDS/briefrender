# Code beside the app

A slide of kind `code_beside_picture` shows a picture of an app on the left and the code behind it on the right. A sentence under the picture says what somebody saw. Above the code stand the file's name and the lines. A name that is too long loses its start, and a sign that the font lacks is shown as `?`; the full path stays in the fact.

```
source folder ── code ──▶ picked lines (text) ─┐
                                               ├─▶ brief.json ── brief ──▶ deck.json ── plan, render ──▶ video
your own PNG of the app ───────────────────────┘
```

Two things are kept apart all the way:

- **What the app did** is the picture and its sentence. Its facts must include one that somebody or something observed.
- **What the code says** is the code. It never counts as proof of what the app did.

## 1. See what can be picked

```
npm run cli -- code <source folder> [--exclude <path>]...
```

This lists the files, and what was left out with the reason. It opens no file, runs nothing, and uses no model and no network. Left out are:

- files that often hold secrets, by their names: `.env`, keys and certificates, `.npmrc`, `.aws`, `secrets/`, `credentials.json` and the like. A source folder that lies in such a folder is refused.
- folders that tools make, such as `node_modules`, `dist` and `.git`
- symbolic links, wherever they lead
- every `--exclude`, a file or a folder. One that names nothing is refused, so that a typing mistake is noticed.

It stops at 5,000 files and folders and says so.

## 2. Pick the lines

```
npm run cli -- code <source folder> --pick src/checkout.ts:5-13 --out picked.json
```

`--pick` can be repeated. For each one, `picked.json` holds a `fact` (the file and its lines), a `code` block that cites it, the file's sha256, and the kinds of slide it `fits`. Copy `fact` into the brief's `facts` and `code` into the slide. Without `--out` the JSON is printed. An existing file is never replaced.

Tabs become two spaces, and an indent that all the lines share and spaces at the ends of lines are removed. Nothing else is changed: code that is too long or too wide is refused, not cut.

The picked lines are searched for keys and passwords. If something looks like one, the whole command writes nothing, and it names the line and not the text. **This search knows common forms only. Read the lines yourself before you publish them.** It also refuses some harmless lines; if you are sure, type the code into the brief yourself. The search does not cover the picture, or code that you type into a brief by hand.

## 3. Write the slide

```json
{
  "kind": "code_beside_picture",
  "heading": "Pressing Pay twice charges once",
  "picture": {
    "path": "order-paid.png",
    "shows": "After two presses of Pay, the page shows one charge of $22.50",
    "fact_ids": ["f_seen"]
  },
  "code": { "text": "…", "fact_ids": ["f_code_17cefb7d46a0"] }
}
```

- `path` is a PNG in the brief's folder or below it: at most 10 MB and 4000 pixels a side, and not a symbolic link. It keeps its proportions. A damaged picture is refused here, not in the middle of a render.
- `shows` has at most 80 characters.
- The picture must cite a fact whose source is a `statement`, a `document` or a `test_run`. A file, a commit or a pull request says what was written, not what happened.
- The code has at most 14 lines of 56 columns, and must cite a fact whose source is a `file`.

[A complete sample](../apps/media-executor/src/brief-deck/samples/code-beside-picture.brief.json), with an invented shop, is in the repository:

```
npm run cli -- brief apps/media-executor/src/brief-deck/samples/code-beside-picture.brief.json --out job
npm run cli -- plan job --stand-in
npm run cli -- render job
```

## What the narration does with it

The model gets the sentence under the picture as evidence of the kind `observation` and the code as `code_output`. The slide's notes tell it to say what the app did only from the observation. That is an instruction, not a guarantee.

So `check` names every scene whose narration cites nothing but code (`Only code cited: …`). Read those yourself: the code may say one thing and the app may do another, and no command can tell.

## Change the picture later

Save the new PNG under the name the brief gives, or name another one in the brief, and run [`update`](updating-a-fact.md). It takes the new picture into the job folder and keeps the rest. If the sentence under the picture is the same, it asks you for the words of the scenes that cite the picture: the new picture may show something else, and no command can tell. Leave the words as they are if they are still true. Do not change the picture in `deck.json` itself: `render` and `check` do not notice that the words are about another one.

## What does not work yet

- **Briefrender does not open or film the app.** You supply the picture. Choosing a running app, signing in, saying which actions are allowed and recording them are separate work.
- **Nothing compares the code with what the app did.** You vouch for the picture: the command checks that a source is named, not that it is true or that the picture shows that app.
- The commit is not recorded by `code`; add `commit` to the fact's source by hand. `.gitignore` is not read, so ignored files are listed unless their names are on the lists above.
- The code has no colours for keywords, and no line can be marked.
