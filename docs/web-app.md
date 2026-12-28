# All your videos in a browser

The web app lists your videos, makes new ones and opens each one in the [script editor](script-editor.md), with its player.

```
npm run cli -- app [<videos folder>] [--port <n>]
```

The videos folder is `briefrender-videos` in your home folder when you name none. That one need not exist yet: it is made with your first video. A folder that you name must exist. The command prints an address, by default `http://127.0.0.1:4181/`; open it in a browser on the same computer. The command never opens one. `--port 0` takes any free port. The `script` command uses 4180, so both can run.

Press Ctrl-C in the terminal to end the app. Work that has begun in any video is finished first, and a paid voice run sends nothing more. With tracking set up, the cost of paid voice runs is still recorded, which can take up to about 20 seconds when the tracking server does not answer; see [What a paid voice run cost](tracing-with-langfuse.md#what-a-paid-voice-run-cost). If your traces are saved in [a folder on a drive that does not answer](collecting-traces.md#when-the-drive-of-the-trace-folder-does-not-answer), the process can stay longer.

## What is a video

Each folder directly inside the videos folder that holds a `deck.json` or a `plan.json`. Its title is the folder's name. The one that changed last comes first; that is the newest time of `deck.json`, `plan.json` and `voice.json`. The length is the one the editor shows, so it follows the audio where there is audio that fits.

- With a `deck.json` but no `plan.json` it says "No script yet" and gives the `plan` command.
- When its files cannot be read, it says why and has no button.
- Other folders are not listed. A folder that is a link is not listed either, and a video whose `deck.json` or `plan.json` is a link out of its folder cannot be opened. This is looked at when the videos are listed and when a video's page is opened, not before each change: if you put a link in the place of a folder while its editor is open, that editor reads and saves where the link leads.
- Folders whose name begins with `.new-video-` are not listed: they are videos that are being made. One that is still there when no app is running is left from a crash, and you can delete it.

The deck and the plan of every video are read for the list, and its audio too, because the length follows it. After 400 MB of audio, newest videos first, a video whose audio does not fit any more is shown without its length. It still opens. A folder with more than 2,000 entries is refused.

## Making a video

"New video" asks for a source: a PowerPoint (.pptx, up to 100 MB), a brief (.json, up to 1 MB) or the sample. Then it asks for the name of the video and for what the viewer should be able to do, and makes the video. It runs the same commands as you would, `decompose` or `brief` and then `plan --stand-in`, without any key and without the network. The words are the free stand-in's. The viewer outcome is kept in the video's folder as `video-goal.json`, but nothing reads it yet.

- The video becomes a folder with its name. Signs that lead elsewhere or that not every system allows are replaced, so "Week 1: start" becomes "Week 1 - start". A name that is taken gets a number.
- The folder appears only when everything worked. After a failure nothing is left, and the page keeps your choices.
- Your file is read, not kept: the folder holds the deck that was made from it.
- One video is made at a time. It goes on when you close the tab, and "New video" shows it again.
- Slides of a PowerPoint need LibreOffice and pdftoppm. On a Mac the app of LibreOffice is found where its installer puts it; pdftoppm comes with `brew install poppler`. Without them the video is made too, and the page says so, but it cannot be played: only its words can be read and changed.
- Ctrl-C waits for the video that is being made. In a terminal it also ends LibreOffice; if it was still drawing the slides, that video is not kept.
- When LangSmith tracing is turned on in the environment, nothing is made, because the deck's text would be sent there.

## Working on a video

"Open video" shows the script editor. Everything in [its description](script-editor.md) holds here too. "All projects", or "‹" in a narrow window, goes back; the browser asks first when there is text that is not saved.

Each video does one piece of work at a time, but two videos can work at once. A voice run goes on when you leave the page or close the tab. Open the video again to see how it ended.

## Who can reach it

Making a video needs the secret of the page "New video". Otherwise the rules are those of [the script editor](script-editor.md#who-can-reach-it): only this computer, only the printed address, and a change needs the secret of the page it comes from. Each video has a secret and a folder of its own, so no address of one video leads to the folder of another, unless you put a link in the place of an open video's folder (see above).

## For maintainers

- `apps/web/server/project-store.ts` is all that the app knows about where videos are kept. Each question to it says for whom; here that is always the same local person (`LOCAL_PRINCIPAL` in `web-app.ts`). `folder-projects.ts` is the one that reads a folder. An id is a hash of the folder's name, and it only picks one of the folders that are there at that moment, so no path ever comes from a request.
- `apps/web/server/web-app.ts` joins the list and the editors. An editor (`openFolderEditor` in `apps/script-editor/server.ts`) is made when its video is first opened and stays until the app ends. The server writes the prefix `/projects/<id>` into the editor's page, which puts it before every `/api/...` address; the addresses of pictures and audio come with it from the server. Its option `save` replaces how changed words are saved; without it they go into `plan.json`.
- `apps/web/server/new-video.ts` answers for the page `/new`: `new-video-request.ts` decides which request may make a video, `make-video.ts` fills a folder with the commands, and `create` of the store keeps it. `cli.ts` hands its `runCli` in, because it imports the app.
- What a video can be made from is one list, `apps/web/client/source-kinds.ts`, which the page and the server share. A new kind is an entry there and the command that reads it in `make-video.ts`.
- Files that are the same for every video (scripts, styles, fonts) stay at the root.
- `apps/web/client` holds the pages "Your videos" and "New video". There is no build step; see [the script editor](script-editor.md#for-maintainers).

`npm run test:pipeline` tests the server and the sentences of the pages. The pages themselves have no automatic test. After a change in `apps/web/client`, open it with several videos, with none, with a broken one and at phone width, and make a video from each kind of source.
