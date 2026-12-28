# All your videos in a browser

The web app lists your videos, makes new ones, with a story that you approve, and opens each one in the [script editor](script-editor.md), with its player.

```
npm run cli -- app [<videos folder>] [--port <n>] [--isolated]
```

The videos folder is `briefrender-videos` in your home folder when you name none. That one need not exist yet: it is made with your first video. A folder that you name must exist. The command prints an address, by default `http://127.0.0.1:4181/`; open it in a browser on the same computer. The command never opens one. `--port 0` takes any free port. The `script` command uses 4180, so both can run. With `--isolated` the app opens files and web pages, and makes videos, only inside a container. A brief and a repository it still reads itself, as text; see [untrusted-files.md](untrusted-files.md).

Press Ctrl-C in the terminal to end the app. Work that has begun in any video is finished first, and a paid voice run sends nothing more. A recording that a page is still sending is not waited for; it stays on the page. With tracking set up, the trace of a paid story and the cost of paid voice runs are still recorded, which can take up to about 20 seconds when the tracking server does not answer; see [What a paid voice run cost](tracing-with-langfuse.md#what-a-paid-voice-run-cost). If your traces are saved in [a folder on a drive that does not answer](collecting-traces.md#when-the-drive-of-the-trace-folder-does-not-answer), the process can stay longer.

## What is a video

Each folder directly inside the videos folder that holds a `deck.json`, a `plan.json` or a `source.json`. Its title is the folder's name. The one that changed last comes first; that is the newest time of `deck.json`, `plan.json`, `voice.json`, `story.json` and `source.json`. The length is the one the editor shows, so it follows the audio where there is audio that fits.

- Without a `plan.json` it is a draft: its source was read, as slides (`deck.json`) or as text (`source.json`). "Go on with the story" opens its page "Story".
- When its files cannot be read, it says why and has no button.
- Other folders are not listed. A folder that is a link is not listed either, and a video whose `deck.json` or `plan.json` is a link out of its folder cannot be opened. This is looked at when the videos are listed and when a video's page is opened, not before each change: if you put a link in the place of a folder while its editor is open, that editor reads and saves where the link leads.
- Folders whose name begins with `.new-video-` are not listed: they are videos that are being made. One that is still there when no app is running is left from a crash, and you can delete it.

The deck and the plan of every video are read for the list, and its audio too, because the length follows it. After 400 MB of audio, newest videos first, a video whose audio does not fit any more is shown without its length. It still opens. A folder with more than 2,000 entries is refused.

## Making a video

"New video" asks for a source and a name. The source is a link, a file, or the sample. [Start from a link or a file](links-and-files.md) lists what can be read, what is refused and how a link is opened safely.

- A **brief** says already what the video tells, so the video is made at once, with `brief` and then `plan --stand-in`.
- A **link or any other file** is only read, as the `take` command does. It becomes a draft: a project without a video, listed under "Your videos" with the button "Go on with the story". Its page "Story" opens at once.

- A link to a **folder of notebooks** leads to a list first, to pick one from. "Use the whole folder" reads the folder as a part of its repository instead. A reload keeps the list; opening "New video" anew begins with a new source.

None of this uses a key, and the words are the free stand-in's. Only a link uses the network: this computer asks the site or GitHub for it. What a link leads to is said before it is opened, from its text alone.

- The project becomes a folder with its name. Signs that lead elsewhere or that not every system allows are replaced, so "Week 1: start" becomes "Week 1 - start". A name that is taken gets a number.
- The folder appears only when everything worked. After a failure nothing is left, and the page keeps your choices.
- Your file is read, not kept: the folder holds the deck that was made from it.
- One source is read at a time. It goes on when you close the tab, and "New video" shows it again.
- Slides of a PowerPoint need LibreOffice and pdftoppm, and a PDF needs pdftoppm and the other programs of Poppler. On a Mac the app of LibreOffice is found where its installer puts it; pdftoppm comes with `brew install poppler`. Without Poppler a PDF is refused. A PowerPoint is read without either of them, and a story can be made of it. Only "Keep my slides as they are" then gives a video that cannot be played.
- Ctrl-C waits for the work that has begun, but stops opening a link. In a terminal it also ends LibreOffice; if it was still drawing the slides, that project is not kept.
- When LangSmith tracing is turned on in the environment, no words and no video are made, because the text would be sent there. A source is still read; reading sends its text nowhere.

## The story

The page "Story" takes a source to an approved [story](story-from-a-source.md) and a first cut. It shows what the project's files say, so you can leave at any step and come back, also after the app was started again.

1. **Who is watching, and what for.** One of three viewers, and what they should be able to do afterwards, in up to 200 characters. "Keep my slides as they are" is the other way: a video of the slides themselves, without a story. It is there only for a PowerPoint or a PDF, while there is no video and no approved story.
2. **The price.** The most it can cost, what is expected, what is sent and to whom, and which parts of the source could not be read. Nothing is sent before you press the button that names the highest price. "Try it free with copied sentences" shows the steps without a model.
3. **The points.** Each sentence stands beside the words of your source that support it, with the place. You can reword, move and remove. Texts of your own are marked, with a warning when a number in them is not in the quotes. What was left out or taken out is folded below.
4. **The first cut.** "Approve and make my first cut" makes new slides from the points and copies the narration from them. It is free.
5. **The spoken words.** In a first cut they repeat the slides. "See what better words cost" shows the most it can cost for a model to write what a speaker would say, for the viewer and the outcome of your story. Only the button that names that price sends anything: the text on your slides and in your speaker notes, and your two answers. The slides stay as they are. For the same slides a model's answers are used again, so other words need other slides: change the story and approve it once more.

In the script editor of a video that has a story, "Story" leads back to this page. A changed story needs your approval again, and the video stays as it is until then. Making it again asks first, because it replaces the slides and the words, also the ones you changed in the editor. New spoken words also ask first when you changed the old ones or a model wrote them. The earlier `plan.json` and `deck.json` are kept once, as `plan.previous.json` and `deck.previous.json`; the slides of your PowerPoint are in the latter after the first cut. If making the new slides or words fails, the old video is untouched.

### What can cost money

Only a story that a model writes, and spoken words that a model writes. Both need `ANTHROPIC_API_KEY` in the environment in which the app is started. Without it the approving buttons are not there. The key is read on the server, given to these two steps only, and never written into a page, an answer or a file.

- One price starts one run at most. A double press, a reload, a second tab or a lost answer never starts another. If the price changed since you saw it, the page shows the new one and waits for your press.
- One paid run goes on at a time in the whole app.
- "Stop" and Ctrl-C send nothing more. What was sent already may still be charged, so the page then says the most it may have cost, or that the cost is not known if the record of it could not be written. Amounts are rounded up to a whole cent.
- The cost stays on record in the project's folder, in `story-cost.json` and `story-cost-history.jsonl`, and for the spoken words in `plan-cost.json` and `plan-cost-history.jsonl`. They are written when a run ends. If the computer or the program is killed during one, there is no record; your Anthropic account shows it.
- If you turned on [tracking](tracing-with-langfuse.md), a paid run is recorded there too: its cost and times, and its texts only if you set `BRIEFRENDER_TRACE_CONTENT=1`. The page says beside the price what is recorded and where.

## Working on a video

"Open video" shows the script editor. Everything in [its description](script-editor.md) holds here too. That includes [recording your voice](script-editor.md#record-your-voice): a take belongs to the video whose page is open. It also includes [your face](script-editor.md#record-your-voice-and-face), with a corner and a size for each video. "All projects", or "‹" in a narrow window, goes back; the browser asks first when there is text that is not saved.

Each video does one piece of work at a time, but two videos can work at once. A voice run goes on when you leave the page or close the tab. Open the video again to see how it ended.

## Who can reach it

Making a video needs the secret of the page "New video", and each project's page "Story" has a secret of its own. Otherwise the rules are those of [the script editor](script-editor.md#who-can-reach-it): only this computer, only the printed address, and a change needs the secret of the page it comes from. Each video has a secret and a folder of its own, so no address of one video leads to the folder of another, unless you put a link in the place of an open video's folder (see above).

## For maintainers

- `apps/web/server/project-store.ts` is all that the app knows about where videos are kept. Each question to it says for whom; here that is always the same local person (`LOCAL_PRINCIPAL` in `web-app.ts`). `folder-projects.ts` is the one that reads a folder. An id is a hash of the folder's name, and it only picks one of the folders that are there at that moment, so no path ever comes from a request.
- `apps/web/server/web-app.ts` joins the list and the editors. An editor (`openFolderEditor` in `apps/script-editor/server.ts`) is made when its video is first opened and stays until the app ends. The server writes the prefix `/projects/<id>` into the editor's page, which puts it before every `/api/...` address; the addresses of pictures and audio come with it from the server. Its option `save` replaces how changed words are saved; without it they go into `plan.json`.
- `apps/web/server/new-video.ts` answers for the page `/new`: `new-video-request.ts` decides which request may make a video, `make-video.ts` fills a folder with takeIn and the commands, and `create` of the store keeps it. `cli.ts` hands its `runCli` in, because it imports the app.
- `apps/web/server/story-pages.ts` answers for `/projects/<id>/story` of every project, and `project-story.ts` holds what is going on in one: one work at a time, and a number (`turn`) that goes out with each price and is used up by the first run it starts. `story-step.ts` is the only file that calls the story step (`apps/cli/src/story-*.ts`), and `words-step.ts` the only one that calls the paid `plan` command, with the digest that was approved. Only these two get the key. A free story gets an empty environment and a `fetch` that refuses.
- `make-video.ts` makes the first cut in the hidden folder `.first-cut` inside the project, then moves it into place under the plan's lock, `plan.json` last. The store's `change` runs such work on a project's folder.
- What a video can be made from is one list, `apps/web/client/source-kinds.ts`, which the page and the server share. All kinds but the brief come from `packages/contracts/src/intake-files.ts` and are read by `takeIn` (`apps/cli/src/take-in.ts`), so a new kind is added there and not in the app. `describe-link.ts` says what a link is.
- Files that are the same for every video (scripts, styles, fonts) stay at the root.
- `apps/web/client` holds the pages "Your videos", "New video" and "Story". What "Story" shows follows from the server's answer (`partsToShow` in `story-words.ts`); it adds nothing to the browser's history. There is no build step; see [the script editor](script-editor.md#for-maintainers).

`npm run test:pipeline` tests the server and the sentences of the pages. The pages themselves have no automatic test. After a change in `apps/web/client`, open it with several videos, with none, with a broken one and at phone width, and make a video from each kind of source. Try a paid story only with a `fetch` of your own, as `story-pages.test.ts` and `words-step.test.ts` do.
