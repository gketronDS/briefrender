# Try new versions on your Mac

Leave one command running. When a fix is pushed to the branch it follows, the fix runs on your Mac about 15 seconds later. You only reload the page. A version that needs new packages takes longer.

This was tested on Linux. **It has not been run on a Mac yet.**

## Set up, once

You need [Homebrew](https://brew.sh). Then, in Terminal:

```
brew install node@24 ffmpeg@6
echo "export PATH=\"$(brew --prefix node@24)/bin:\$PATH\"" >> ~/.zshrc
echo "export PATH=\"$(brew --prefix ffmpeg@6)/bin:\$PATH\"" >> ~/.zshrc
```

Homebrew does not put these two on your `PATH` by itself; the `echo` lines do. Open a new Terminal window and check: `node --version` must say 22.18 or later, and `ffmpeg -version` must say 6.1. Plain `brew install ffmpeg` does not work here: it no longer has `drawtext`, which writes the captions.

Get the code, in a folder used only for this:

```
git clone https://github.com/gketronDS/briefrender.git ~/briefrender-try
cd ~/briefrender-try
npm ci
```

Make a video folder to try things on. This is free and needs no key:

```
npm run cli -- brief apps/media-executor/src/brief-deck/samples/week-of-pull-requests.brief.json --out ~/briefrender-videos/first
npm run cli -- plan ~/briefrender-videos/first --stand-in
```

## The loop

```
cd ~/briefrender-try
npm run try -- ~/briefrender-videos/first
```

1. The first start installs packages. Then it prints an address, normally `http://127.0.0.1:4180/`. Open it in your browser. It shows the [script editor](script-editor.md).
2. Try things. Tell Claude what to fix.
3. When the fix is pushed, the terminal prints `Running`, the version, its title and the time. Save your text if you can, then reload the page. The page is never reloaded for you, because text you have not saved exists only there.
4. If the terminal says that a version is not running, send Claude the output above that line. The next push is picked up by itself.

If port 4180 is taken, add `--port 4181`.

Press Ctrl-C to stop. The page finishes work that has begun; a second Ctrl-C ends it at once. The last line always starts with `Stopped:` and gives the reason.

To run another command in the version you are trying, for example to make the video:

```
cd ~/briefrender-try/trying
npm run cli -- render ~/briefrender-videos/first
```

## Try another branch

Press Ctrl-C and start again with its name:

```
npm run try -- ~/briefrender-videos/first --branch <name>
```

## Who can put code on your Mac this way

Anyone who can push to this repository on GitHub. While the command runs, what they push to the branch you follow runs on your Mac, as you, without asking. So protect your GitHub sign-in with two-factor authentication, and stop the command when you are not using it. A pull request from someone else's fork cannot reach you: only branches of this one repository are followed.

Keys such as `ANTHROPIC_API_KEY` and `ELEVENLABS_API_KEY` are not handed to the page, so it cannot buy a voice. This keeps keys out of the page's environment. **It is not a sandbox**: the code runs as you and could read your files, also a file that holds a key. Never paste the contents of a `.env` file into a chat, and look for keys in output before you send it.

## What it never does

- It never changes your own files in `~/briefrender-try` or switches its branch. The tried version is in the folder `trying` inside it.
- It never overwrites changes you made in `trying`. It then says which files they are and waits. Undo the changes, or copy what you want to keep and delete the folder `trying`; the update follows by itself.
- It never opens the browser, reloads the page or pushes anything.

The page itself does change your video folder when you save, as always. A new version can have faults, so try it on a copy of a video that matters.

## Go back, or go on after it stops

- **An earlier version:** ask Claude to push it, or follow a branch that has it. `--branch main` is the last version that was merged.
- **It stopped, or the Mac was restarted:** run the same command again. Nothing needs to be cleaned up first.
- **It says the port is in use:** an earlier page may still be open. `lsof -nP -iTCP:4180 -sTCP:LISTEN` shows which program it is; end it with `kill <PID>`.
- **A newer version of the command itself:** press Ctrl-C, then `git pull && npm ci` in `~/briefrender-try`. The loop updates only `trying`, not itself.
- **Remove it all:** stop the command and delete `~/briefrender-try`. Your videos are in `~/briefrender-videos`.

## For maintainers

The code is in `infra/try-loop`: `try-command.ts` checks what the command needs and hears Ctrl-C, `try-loop.ts` decides what to do each round, `followed-branch.ts` and `tried-copy.ts` use Git, `install.ts` runs npm, and `page-process.ts` runs the page. Its tests use a local repository in place of GitHub. To try the loop by hand without GitHub, see `testing/try-local.ts`.
