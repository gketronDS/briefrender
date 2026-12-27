# All your videos in a browser

The web app is one page that lists your videos and opens each one in the [script editor](script-editor.md), with its player.

```
npm run cli -- app [<videos folder>] [--port <n>]
```

The videos folder is `briefrender-videos` in your home folder when you name none. That one need not exist yet: the page then says how to make a first video, and a video made later appears when you reload. A folder that you name must exist. The command prints an address, by default `http://127.0.0.1:4181/`; open it in a browser on the same computer. The command never opens one. `--port 0` takes any free port. The `script` command uses 4180, so both can run.

Press Ctrl-C in the terminal to end the app. Work that has begun in any video is finished first, and a paid voice run sends nothing more. With tracking set up, the cost of paid voice runs is still recorded, which can take up to about 20 seconds when the tracking server does not answer; see [What a paid voice run cost](tracing-with-langfuse.md#what-a-paid-voice-run-cost). If your traces are saved in [a folder on a drive that does not answer](collecting-traces.md#when-the-drive-of-the-trace-folder-does-not-answer), the process can stay longer.

## What is a video

Each folder directly inside the videos folder that holds a `deck.json` or a `plan.json`. Its title is the folder's name. The one that changed last comes first; that is the newest time of `deck.json`, `plan.json` and `voice.json`. The length is the one the editor shows, so it follows the audio where there is audio that fits.

- With a `deck.json` but no `plan.json` it says "No script yet" and gives the `plan` command.
- When its files cannot be read, it says why and has no button.
- Other folders are not listed. A folder that is a link is not listed either, and a video whose `deck.json` or `plan.json` is a link out of its folder cannot be opened. This is looked at when the videos are listed and when a video's page is opened, not before each change: if you put a link in the place of a folder while its editor is open, that editor reads and saves where the link leads.
- When the folder holds no video, the page gives the two commands that make a first one from a sample brief.

The deck and the plan of every video are read for the list, and its audio too, because the length follows it. After 400 MB of audio, newest videos first, a video whose audio does not fit any more is shown without its length. It still opens. A folder with more than 2,000 entries is refused.

## Working on a video

"Open video" shows the script editor. Everything in [its description](script-editor.md) holds here too. "All projects", or "‹" in a narrow window, goes back; the browser asks first when there is text that is not saved.

Each video does one piece of work at a time, but two videos can work at once. A voice run goes on when you leave the page or close the tab. Open the video again to see how it ended.

## Who can reach it

The rules are those of [the script editor](script-editor.md#who-can-reach-it): only this computer, only the printed address, and a change needs the secret of the page it comes from. Each video has a secret and a folder of its own, so no address of one video leads to the folder of another, unless you put a link in the place of an open video's folder (see above).

## For maintainers

- `apps/web/server/project-store.ts` is all that the app knows about where videos are kept. Each question to it says for whom; here that is always the same local person (`LOCAL_PRINCIPAL` in `web-app.ts`). `folder-projects.ts` is the one that reads a folder. An id is a hash of the folder's name, and it only picks one of the folders that are there at that moment, so no path ever comes from a request.
- `apps/web/server/web-app.ts` joins the list and the editors. An editor (`openFolderEditor` in `apps/script-editor/server.ts`) is made when its video is first opened and stays until the app ends. The server writes the prefix `/projects/<id>` into the editor's page, which puts it before every `/api/...` address; the addresses of pictures and audio come with it from the server. Its option `save` replaces how changed words are saved; without it they go into `plan.json`.
- Files that are the same for every video (scripts, styles, fonts) stay at the root.
- `apps/web/client` is the page "Your videos". There is no build step; see [the script editor](script-editor.md#for-maintainers).

`npm run test:pipeline` tests the server and the sentences on a card. The page itself has no automatic test. After a change in `apps/web/client`, open it with several videos, with none, with a broken one and at phone width.
