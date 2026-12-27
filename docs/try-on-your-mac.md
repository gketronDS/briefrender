# Try new versions on your Mac

Leave one command running. It starts what Briefrender needs on your Mac and shows the page. When a fix is pushed, or a pull request is merged, the new version runs on your Mac about 15 seconds later. You only reload the page. A version that needs new packages takes longer.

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

Langfuse, which keeps a record of planning runs, is optional; everything else works without it. To have it, install [Docker Desktop](https://docs.docker.com/desktop/setup/install/mac-install/), open it once, and make Langfuse's passwords, once:

```
cd ~/briefrender-try
node infra/langfuse/make-env.ts
```

If you already did this in another folder, copy `infra/langfuse/.env` and `infra/langfuse/.env.cli` from there instead: the databases keep their first passwords. [Tracking of plan runs](tracing-with-langfuse.md#set-up-your-own-server) says how much memory and disk Langfuse wants and how to sign in.

## Start everything

Each time you are at your computer, in a Terminal window where no key is set (see [keys](#keys)):

```
cd ~/briefrender-try && npm run local
```

This opens Docker if it is not running, starts Langfuse in it, and runs the page with [the loop](#the-loop) below. It uses the video folder `~/briefrender-videos/first`; for another one, type `npm run local -- <folder>`. The options of `try` work here too.

- The page does not wait for Docker. The first start of Langfuse downloads it, which takes some minutes. The terminal says when it answers, at <http://localhost:3000>.
- If Docker or Langfuse does not work, the terminal says so in a line, and the page runs anyway.
- Ctrl-C ends the page only. Langfuse goes on in Docker, and starts again whenever Docker does, until you stop it:

  ```
  npm run local -- stop
  ```

  That keeps all data and leaves Docker itself open.

Langfuse is started from your own files in `~/briefrender-try`, not from the tried version, so a push does not change what this command runs in Docker. Your `git pull` does.

## The loop

The same without Docker:

```
cd ~/briefrender-try
npm run try -- ~/briefrender-videos/first
```

1. The first start installs packages. Then it prints an address, normally `http://127.0.0.1:4180/`. Open it in your browser. It shows the [script editor](script-editor.md).
2. Try things. Tell Claude what to fix.
3. When the fix is pushed, the terminal prints `Running`, the version, its title and the time. **Copy any text you have not saved, then reload the page.** The old tab can no longer save after an update. The page is never reloaded for you, because that text exists only there.
4. If the terminal says that a version is not running, send Claude the output above that line. The next push is picked up by itself. If you think the fault was a passing one, press Ctrl-C and run the same command again.

It follows two branches: `main`, where merged pull requests arrive, and the branch Claude pushes fixes to. It runs the one with the newer last commit, and the `Running` line says which one that is. When `main` is the newer one but lacks some of the fixes, it says so.

If port 4180 is taken, add `--port 4181`.

Press Ctrl-C to stop. The page finishes work that has begun; a second Ctrl-C ends it at once. The last line always starts with `Stopped:` and gives the reason.

To run another command in the version you are trying, for example to make the video, first stop the loop, because an update would replace files that the command is using. Then:

```
cd ~/briefrender-try/trying
npm run cli -- render ~/briefrender-videos/first
```

## Try another branch

Press Ctrl-C and start again with its name (`npm run local -- --branch <name>` works too). Only that one branch is then followed, not `main`:

```
npm run try -- ~/briefrender-videos/first --branch <name>
```

## Who can put code on your Mac this way

Anyone who can push to this repository on GitHub. While the command runs, what they push to a branch you follow, or merge into it, runs on your Mac, as you, without asking. So protect your GitHub sign-in with two-factor authentication, and stop the command when you are not using it. A pull request from someone else's fork cannot reach you: only branches of this one repository are followed.

### Keys

The page is not given keys such as `ANTHROPIC_API_KEY` and `ELEVENLABS_API_KEY`, also when they are set in your Terminal. **But it is not a sandbox**: the code runs as you, so it could read your files, or the keys of other programs you have running, such as this command itself. To be sure, start the command from a Terminal window in which no key is set. Never paste the contents of a `.env` file into a chat, and look for keys in output before you send it.

## What it never does

- It never changes your own files in `~/briefrender-try` or switches its branch. The tried version is in the folder `trying` inside it.
- It never overwrites changes you made in `trying`. It then says which files they are and waits. Undo the changes, or copy what you want to keep and delete the folder `trying`; the update follows by itself. If you made a commit there, first run `git branch <name>` in `trying`: copying the folder does not keep a commit, a branch does.
- It never opens the browser, reloads the page or pushes anything.

The page itself does change your video folder when you save, as always. A new version can have faults, so try it on a copy of a video that matters.

## Go back, or go on after it stops

- **An earlier version:** ask Claude to push it, or follow a branch that has it. `--branch main` runs only what was merged.
- **It stopped, or the Mac was restarted:** run the same command again. Only if it stopped hard (a crash, a power cut) during the very first start can the folder `trying` be half filled. The command then says that files in it were changed, or that a version is not running. If you made no changes there, delete `trying` and start again.
- **It says the port is in use:** an earlier page may still be open. `lsof -nP -iTCP:4180 -sTCP:LISTEN` shows which program it is; end it with `kill <PID>`.
- **A newer version of the command itself:** press Ctrl-C, then `git pull && npm ci && npm run local` in `~/briefrender-try`. The loop updates only `trying`, not itself.
- **It says that your Git settings replace the address:** a setting such as `url.<address>.insteadOf` sends Git to another place. This shows only which files have such a setting:

  ```
  git config --show-origin --get-regexp '^url\.' | cut -f1
  ```

  Open that file yourself and do not send its lines to anyone: such an address often has a GitHub token in it.
- **Remove it all:** stop the command. If you started Langfuse, also run `docker compose --project-directory infra/langfuse down --volumes`; this deletes its records. Then delete `~/briefrender-try`. Your videos are in `~/briefrender-videos`.

## For maintainers

`npm run local` is in `infra/local`: `services.ts` is the list of what runs in Docker, and `local-command.ts` runs the loop with it. The loop is in `infra/try-loop`: `try-command.ts` checks what the command needs and hears Ctrl-C, `try-loop.ts` decides what to do each round, `followed-branches.ts` and `tried-copy.ts` use Git, `install.ts` runs npm, and `page-process.ts` runs the page. The tests use a local repository in place of GitHub and a stand-in for Docker; no test starts a container. To try the loop by hand without GitHub, see `testing/try-local.ts`.
